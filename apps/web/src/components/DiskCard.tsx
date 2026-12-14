import { DISK_LEVELS, diskLevel, getDisk } from '../lib/adminDisk.ts'
import { useLoad } from '../lib/useLoad.ts'
import { spaceLabel } from '../lib/xrays.ts'

/** The server's disk on the platform panel: used / free, a bar that turns yellow at 60% and red at 80%. */
export function DiskCard() {
  const { data } = useLoad(getDisk, [])
  if (!data) return null
  const level = diskLevel(data)
  const { color, text } = DISK_LEVELS[level]
  const pct = data.totalBytes > 0 ? Math.round((data.usedBytes / data.totalBytes) * 100) : 0
  return (
    <section style={{ borderTopColor: color }} className="flex flex-col gap-3 rounded-xl border border-line border-t-4 bg-white p-5" aria-label="مساحة السيرفر" data-testid="disk-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-bold">مساحة السيرفر</h2>
        <span style={{ color }} className="text-2xl font-bold">
          {pct}%
        </span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-[#e6ebf1]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="المستخدم من القرص">
        <div style={{ width: `${pct}%`, background: color }} className="h-full rounded-full" />
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-[#33445b]">
        <span>
          مستخدم: <strong>{spaceLabel(data.usedBytes)}</strong> من {spaceLabel(data.totalBytes)}
        </span>
        <span>
          متبقٍّ: <strong>{spaceLabel(data.freeBytes)}</strong>
        </span>
        <span>
          صور كل العيادات: <strong>{spaceLabel(data.picturesBytes)}</strong>
        </span>
      </div>
      <p style={{ color }} className="text-[13px] font-semibold">
        {text}
      </p>
    </section>
  )
}
