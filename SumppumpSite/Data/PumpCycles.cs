using System.Globalization;
using Microsoft.EntityFrameworkCore;

namespace SumppumpSite.Data;

// Every pump run of the last 90 days, kept in memory for the Pump cycles page.
//
// Kept cheap for the Azure Free tier:
// - The first request after the app starts finds the runs in the whole history once. SQLite does the
//   work with window functions, so only the few rows where the level dropped leave the database.
// - After that, each request only scans readings newer than the last scan (a handful of rows),
//   and at most once every 10 s however many browsers are open.
// - A run costs a few dozen bytes, so 90 days of them is well under 1 MB.
//
// Runs are found the same way as on the Home page: the level falls at least PumpDropInches within
// 90 s, counted once per 3 minutes. "Pumped" is the highest level in the 90 s before minus the lowest
// level in the 3 minutes after.
public class PumpCycles(IDbContextFactory<SumpDb> dbFactory, IConfiguration config)
{
    public const int HistoryDays = 90;
    const long HistoryMs = HistoryDays * 86_400_000L;
    const long MinRescanMs = 10_000;
    // A run near the end of the last scan may still have been draining, so each update looks this far back again.
    const long OverlapMs = ReadingStore.PumpWindowMs + ReadingStore.PumpRunGapMs;

    static readonly string DetectSql = string.Create(CultureInfo.InvariantCulture, $"""
        SELECT Ts, ROUND(PeakBefore - Trough, 2) AS Pumped FROM (
            SELECT Ts, Level,
                MAX(Level) OVER (ORDER BY Ts RANGE BETWEEN {ReadingStore.PumpWindowMs} PRECEDING AND 1 PRECEDING) AS PeakBefore,
                MIN(Level) OVER (ORDER BY Ts RANGE BETWEEN CURRENT ROW AND {ReadingStore.PumpRunGapMs} FOLLOWING) AS Trough
            FROM Readings
            WHERE Ts >= {"{0}"} AND Ts <= {"{1}"})
        WHERE Ts >= {"{2}"} AND PeakBefore - Level >= {ReadingStore.PumpDropInches}
        """);

    readonly SemaphoreSlim gate = new(1, 1);
    readonly List<PumpCycle> cycles = [];   // oldest first
    long scannedTo;                         // 0 = nothing scanned yet
    long lastScanAt;

    // Gallons per inch of depth for a round pit: area (sq in) / 231 cu in per gallon.
    public double GallonsPerInch { get; } =
        config.GetValue<double?>("Pit:DiameterInches") is double d and > 0 ? Math.PI * d * d / 4 / 231 : 0;

    public async Task<CycleWindow> WindowAsync(long startMs, long endMs)
    {
        await gate.WaitAsync();
        try
        {
            await CatchUpAsync();
            int i = cycles.FindIndex(c => c.Ts >= startMs);
            if (i < 0) i = cycles.Count;
            int j = cycles.FindIndex(i, c => c.Ts > endMs);
            if (j < 0) j = cycles.Count;
            int e = Math.Max(0, i - 2);
            return new CycleWindow(cycles.GetRange(i, j - i), cycles.GetRange(e, i - e), GallonsPerInch);
        }
        finally { gate.Release(); }
    }

    async Task CatchUpAsync()
    {
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (now - lastScanAt < MinRescanMs) return;

        long oldest = now - HistoryMs;
        long from = scannedTo == 0 ? oldest : Math.Max(oldest, scannedTo - OverlapMs);

        await using var db = await dbFactory.CreateDbContextAsync();
        var found = await db.Database
            .SqlQueryRaw<Candidate>(DetectSql, from - ReadingStore.PumpWindowMs, now, from)
            .OrderBy(c => c.Ts)
            .ToListAsync();

        // Runs in the rescanned stretch are found again; drop the old copies and anything past 90 days.
        cycles.RemoveAll(c => c.Ts >= from || c.Ts < oldest);
        long lastRun = cycles.Count > 0 ? cycles[^1].Ts : 0;
        foreach (var c in found)
        {
            if (c.Ts - lastRun < ReadingStore.PumpRunGapMs) continue;
            cycles.Add(new PumpCycle(c.Ts, Math.Max(0, c.Pumped)));
            lastRun = c.Ts;
        }
        scannedTo = lastScanAt = now;
    }

    public sealed class Candidate
    {
        public long Ts { get; set; }
        public double Pumped { get; set; }
    }
}
