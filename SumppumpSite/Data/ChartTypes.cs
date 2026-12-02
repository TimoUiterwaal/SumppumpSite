namespace SumppumpSite.Data;

// One point on the chart. For long spans it stands for a bucket of readings:
// V is their average, Lo and Hi the lowest and highest.
public record ChartPoint(long T, double V, double Lo, double Hi);

// LastTs (newest reading in the window) and LastPumpRunTs let a live chart ask for only what's new.
public record ChartData(int BucketSeconds, int PumpRuns, double? Lowest, double? Highest, List<ChartPoint> Points,
    long? LastTs = null, long? LastPumpRunTs = null);

// What changed since a live chart's last refresh. Points replace any chart points at or after Points[0].T.
public record ChartUpdate(List<ChartPoint> Points, int NewPumpRuns, double? Lowest, double? Highest,
    long? LastTs, long? LastPumpRunTs);

// A horizontal line across the chart, in the same units as the level.
public record ChartMark(double Y, string Label);

// One pump run: when it was detected (Unix ms) and how far the level fell during it (inches).
public record PumpCycle(long Ts, double Pumped);

// The pump runs in a window, plus up to two runs just before it so the first runs in the window
// have a gap too. GallonsPerInch is 0 when the pit size isn't configured.
public record CycleWindow(List<PumpCycle> Cycles, List<PumpCycle> Earlier, double GallonsPerInch);
