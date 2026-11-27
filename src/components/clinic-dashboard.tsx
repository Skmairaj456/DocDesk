"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AlertTriangle, CalendarClock, Phone } from "lucide-react";
import { DASHBOARD_PERIODS, type DashboardData, type DayOutcome } from "@/lib/dashboard";

type Props = { data: DashboardData & { timezone: string } };

// Categorical slots 1-4 of the reference palette, in fixed order; the stack follows the same order.
const OUTCOMES: { key: DayOutcome; label: string; color: string }[] = [
  { key: "completed", label: "Completed", color: "#2a78d6" },
  { key: "noShow", label: "No-show", color: "#eb6834" },
  { key: "cancelled", label: "Cancelled", color: "#1baf7a" },
  // Booked, arrived or with the doctor: upcoming today, or past visits nobody marked completed / no-show.
  { key: "scheduled", label: "Not closed", color: "#eda100" },
];
// Sequential blue ramp (steps 100 → 650) for the heatmap.
const BLUES = ["#cde2fb", "#9ec5f4", "#6da7ec", "#3987e5", "#256abf", "#184f95", "#104281"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const shortDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const longDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const hourLabel = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? "AM" : "PM"}`;
const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "–");

function niceMax(value: number) {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((candidate) => candidate * 4 >= value) ?? magnitude * 10;
  return step * 4;
}

function Delta({ current, previous, period }: { current: number; previous: number; period: number }) {
  if (!previous) return <span className="dash-delta">No data for the previous {period} days</span>;
  const change = Math.round(((current - previous) / previous) * 100);
  return <span className="dash-delta">{change === 0 ? "Same as" : `${change > 0 ? "▲" : "▼"} ${Math.abs(change)}% vs`} previous {period} days</span>;
}

function Tile({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <article className="dash-tile">
      <p>{label}</p>
      <strong>{value}</strong>
      {children}
    </article>
  );
}

function DailyChart({ days }: { days: DashboardData["days"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(0, ...days.map((day) => OUTCOMES.reduce((sum, { key }) => sum + day[key], 0))));
  const labelEvery = days.length <= 7 ? 1 : days.length <= 31 ? 5 : 14;
  const hovered = hover === null ? null : days[hover];

  return (
    <section className="dash-card dash-wide">
      <header className="dash-card-header">
        <div><h2>Appointments per day</h2><p>By how each visit ended. &ldquo;Not closed&rdquo; on a past day means the visit was never marked completed or no-show.</p></div>
        <ul className="dash-legend">{OUTCOMES.map((outcome) => <li key={outcome.key}><i style={{ background: outcome.color }} />{outcome.label}</li>)}</ul>
      </header>
      <div className="dash-bars" onMouseLeave={() => setHover(null)}>
        <div className="dash-grid" aria-hidden="true">
          {[4, 3, 2, 1, 0].map((step) => <div key={step}><span>{(max / 4) * step}</span></div>)}
        </div>
        <div className="dash-columns" role="img" aria-label="Stacked bar chart of appointments per day by outcome. A table view follows.">
          {days.map((day, index) => {
            const parts = OUTCOMES.filter(({ key }) => day[key] > 0);
            return (
              <div key={day.date} className={`dash-column${hover === index ? " is-hover" : ""}`} onMouseEnter={() => setHover(index)}>
                <div className="dash-stack" style={{ height: `${(parts.reduce((sum, { key }) => sum + day[key], 0) / max) * 100}%` }}>
                  {parts.map(({ key, color }) => <span key={key} style={{ background: color, flexGrow: day[key] }} />)}
                </div>
                <small>{index % labelEvery === 0 || (index === days.length - 1 && index % labelEvery >= labelEvery / 2) ? shortDate(day.date) : ""}</small>
              </div>
            );
          })}
        </div>
        {hovered && hover !== null && (
          <div className="dash-tooltip" style={{ left: `${((hover + 0.5) / days.length) * 100}%` }} role="status">
            <strong>{longDate(hovered.date)}</strong>
            {OUTCOMES.map(({ key, label, color }) => <span key={key}><i style={{ background: color }} />{label}<b>{hovered[key]}</b></span>)}
          </div>
        )}
      </div>
      <details className="dash-table-toggle">
        <summary>Show as table</summary>
        <div className="dash-table-scroll">
          <table className="dash-table">
            <thead><tr><th>Date</th>{OUTCOMES.map(({ key, label }) => <th key={key}>{label}</th>)}</tr></thead>
            <tbody>{days.map((day) => <tr key={day.date}><td>{longDate(day.date)}</td>{OUTCOMES.map(({ key }) => <td key={key}>{day[key]}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function Heatmap({ cells }: { cells: DashboardData["heatmap"] }) {
  const [hover, setHover] = useState<{ weekday: number; hour: number } | null>(null);
  const counts = useMemo(() => new Map(cells.map((cell) => [`${cell.weekday}:${cell.hour}`, cell.count])), [cells]);
  const hours = cells.map((cell) => cell.hour);
  const first = hours.length ? Math.min(9, ...hours) : 9;
  const last = hours.length ? Math.max(17, ...hours) : 17;
  const columns = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const max = Math.max(1, ...cells.map((cell) => cell.count));
  const shade = (count: number) => (count === 0 ? undefined : BLUES[Math.min(BLUES.length - 1, Math.floor((count / max) * (BLUES.length - 1)))]);

  return (
    <section className="dash-card">
      <header className="dash-card-header"><div><h2>Busiest hours</h2><p>Visits by weekday and start hour</p></div></header>
      {cells.length === 0 ? <p className="dash-empty">No visits in this period yet.</p> : (
        <div className="dash-heatmap-scroll">
          <div className="dash-heatmap" style={{ gridTemplateColumns: `36px repeat(${columns.length}, minmax(22px, 1fr))` }} onMouseLeave={() => setHover(null)}>
            <span />
            {columns.map((hour) => <small key={hour} className="dash-heat-hour">{hour % 3 === 0 || hour === first ? hourLabel(hour) : ""}</small>)}
            {WEEKDAYS.map((name, row) => (
              <div key={name} className="dash-heat-row" style={{ display: "contents" }}>
                <small className="dash-heat-day">{name}</small>
                {columns.map((hour) => {
                  const count = counts.get(`${row + 1}:${hour}`) ?? 0;
                  const active = hover?.weekday === row + 1 && hover.hour === hour;
                  return (
                    <span key={hour} className={`dash-heat-cell${active ? " is-hover" : ""}`} style={{ background: shade(count) }} onMouseEnter={() => setHover({ weekday: row + 1, hour })} aria-label={`${name} ${hourLabel(hour)}: ${count} visits`}>
                      {active && <em className="dash-heat-tip">{name} {hourLabel(hour)} · <b>{count}</b> {count === 1 ? "visit" : "visits"}</em>}
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="dash-heat-scale"><span>Fewer</span>{BLUES.map((color) => <i key={color} style={{ background: color }} />)}<span>More (max {max})</span></div>
        </div>
      )}
    </section>
  );
}

function formatDateTime(iso: string, timezone: string) {
  return new Date(iso).toLocaleString("en-IN", { timeZone: timezone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

export default function ClinicDashboard({ data }: Props) {
  const { totals, previous, period } = data;
  const closed = totals.completed + totals.noShows;

  return (
    <div className="dash">
      <div className="dash-top">
        <div>
          <p className="eyebrow">CLINIC DASHBOARD</p>
          <h1>How the clinic is doing</h1>
          <p className="dash-range">{longDate(data.from)} – {longDate(data.to)}</p>
        </div>
        <nav className="dash-periods" aria-label="Period">
          {DASHBOARD_PERIODS.map((days) => (
            <Link key={days} href={`/dashboard?days=${days}`} className={days === period ? "is-active" : ""} aria-current={days === period ? "page" : undefined}>Last {days} days</Link>
          ))}
        </nav>
      </div>

      <div className="dash-tiles">
        <Tile label="Appointments" value={String(totals.appointments)}><Delta current={totals.appointments} previous={previous.appointments} period={period} /></Tile>
        <Tile label="Visits completed" value={String(totals.completed)}><Delta current={totals.completed} previous={previous.completed} period={period} /></Tile>
        <Tile label="No-show rate" value={percent(totals.noShows, closed)}><span className="dash-delta">{totals.noShows} of {closed} closed visits</span></Tile>
        <Tile label="Cancellations" value={String(totals.cancelled)}><span className="dash-delta">{percent(totals.cancelled, totals.cancelled + totals.appointments)} of all bookings</span></Tile>
        <Tile label="New patients" value={String(totals.newPatients)}><Delta current={totals.newPatients} previous={previous.newPatients} period={period} /></Tile>
        <Tile label="Booked on WhatsApp" value={percent(totals.viaWhatsApp, totals.appointments)}><span className="dash-delta">{totals.viaWhatsApp} of {totals.appointments} appointments</span></Tile>
      </div>

      <div className="dash-cards">
        <DailyChart days={data.days} />
        <Heatmap cells={data.heatmap} />

        <section className="dash-card">
          <header className="dash-card-header"><div><h2>By doctor</h2><p>Cancelled visits are not counted as appointments</p></div></header>
          <div className="dash-table-scroll">
            <table className="dash-table">
              <thead><tr><th>Doctor</th><th>Appointments</th><th>Completed</th><th>No-shows</th><th>Cancelled</th></tr></thead>
              <tbody>
                {data.doctors.map((doctor) => (
                  <tr key={doctor.id}><td>{doctor.name}</td><td>{doctor.appointments}</td><td>{doctor.completed}</td><td>{doctor.noShows}</td><td>{doctor.cancelled}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="dash-card">
          <header className="dash-card-header"><div><h2>Follow-ups due</h2><p>Open follow-ups overdue or due in the next 7 days</p></div><CalendarClock size={18} aria-hidden="true" /></header>
          {data.followUps.length === 0 ? <p className="dash-empty">Nothing due. All follow-ups are on track.</p> : (
            <ul className="dash-list">
              {data.followUps.map((entry) => (
                <li key={entry.id}>
                  <div><strong>{entry.patientName}</strong><span>{entry.type === "REVISION" ? "Revision" : "Follow-up"} · {entry.doctorName}</span></div>
                  <div className="dash-list-side">
                    {entry.overdue ? <span className="dash-badge is-overdue"><AlertTriangle size={12} aria-hidden="true" /> Overdue</span> : <span className="dash-badge">Due</span>}
                    <small>{formatDateTime(entry.dueAt, data.timezone)}</small>
                    <a href={`tel:${entry.phone.replace(/\s/g, "")}`} className="dash-call"><Phone size={12} aria-hidden="true" /> {entry.phone}</a>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="dash-card">
          <header className="dash-card-header"><div><h2>Missed visits to call back</h2><p>No-shows in the last 7 days</p></div><Phone size={18} aria-hidden="true" /></header>
          {data.recentNoShows.length === 0 ? <p className="dash-empty">No missed visits in the last 7 days.</p> : (
            <ul className="dash-list">
              {data.recentNoShows.map((entry) => (
                <li key={entry.id}>
                  <div><strong>{entry.patientName}</strong><span>{entry.doctorName} · {formatDateTime(entry.startsAt, data.timezone)}</span></div>
                  <div className="dash-list-side"><a href={`tel:${entry.phone.replace(/\s/g, "")}`} className="dash-call"><Phone size={12} aria-hidden="true" /> {entry.phone}</a></div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
