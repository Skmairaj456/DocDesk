import { AppointmentStatus, FollowUpStatus, type Prisma } from "@prisma/client";
import { clinicLocalDate, localDayBounds, localScheduleTime } from "./booking-time.mjs";

export const DASHBOARD_PERIODS = [7, 30, 90] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];

// How a visit ended up. "Scheduled" is anything not yet closed: booked, arrived or with the doctor.
export type DayOutcome = "completed" | "noShow" | "cancelled" | "scheduled";

export type DashboardData = {
  period: DashboardPeriod;
  from: string; // first local date of the period
  to: string; // today, local
  totals: {
    appointments: number; // excluding cancelled
    completed: number;
    noShows: number;
    cancelled: number;
    newPatients: number;
    viaWhatsApp: number; // excluding cancelled
  };
  previous: { appointments: number; completed: number; newPatients: number };
  days: ({ date: string } & Record<DayOutcome, number>)[];
  // Visits (excluding cancelled) by local weekday (1 = Mon) and hour of day.
  heatmap: { weekday: number; hour: number; count: number }[];
  doctors: { id: string; name: string; appointments: number; completed: number; noShows: number; cancelled: number }[];
  followUps: { id: string; patientName: string; phone: string; doctorName: string; dueAt: string; type: string; overdue: boolean }[];
  recentNoShows: { id: string; patientName: string; phone: string; doctorName: string; startsAt: string }[];
};

function shiftDate(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function outcomeOf(status: AppointmentStatus): DayOutcome {
  if (status === AppointmentStatus.COMPLETED) return "completed";
  if (status === AppointmentStatus.NO_SHOW) return "noShow";
  if (status === AppointmentStatus.CANCELLED) return "cancelled";
  return "scheduled";
}

export function parsePeriod(value: string | string[] | undefined): DashboardPeriod {
  const number = Number(Array.isArray(value) ? value[0] : value);
  return (DASHBOARD_PERIODS as readonly number[]).includes(number) ? (number as DashboardPeriod) : 30;
}

export async function loadDashboard(
  tx: Prisma.TransactionClient,
  input: { clinicId: string; timezone: string; period: DashboardPeriod; now?: Date },
): Promise<DashboardData> {
  const now = input.now ?? new Date();
  const { clinicId, timezone, period } = input;
  const to = clinicLocalDate(now, timezone);
  const from = shiftDate(to, -(period - 1));
  const start = localDayBounds(from, timezone).start;
  const end = localDayBounds(to, timezone).end;
  const previousStart = localDayBounds(shiftDate(from, -period), timezone).start;
  const weekAgo = localDayBounds(shiftDate(to, -6), timezone).start;
  const weekAhead = localDayBounds(shiftDate(to, 7), timezone).end;

  const doctorName = { select: { membership: { select: { user: { select: { displayName: true } } } } } } as const;
  const [appointments, previousAppointments, newPatients, previousPatients, doctors, followUps, noShows] = await Promise.all([
    tx.appointment.findMany({
      where: { clinicId, startsAt: { gte: start, lt: end } },
      select: { startsAt: true, status: true, source: true, doctorId: true },
    }),
    tx.appointment.groupBy({
      by: ["status"],
      where: { clinicId, startsAt: { gte: previousStart, lt: start }, status: { not: AppointmentStatus.CANCELLED } },
      _count: { _all: true },
    }),
    tx.patient.count({ where: { clinicId, createdAt: { gte: start, lt: end } } }),
    tx.patient.count({ where: { clinicId, createdAt: { gte: previousStart, lt: start } } }),
    tx.doctorProfile.findMany({ where: { clinicId }, select: { id: true, membership: { select: { isActive: true, user: { select: { displayName: true } } } } } }),
    tx.followUp.findMany({
      where: { clinicId, status: FollowUpStatus.OPEN, dueAt: { lt: weekAhead } },
      select: { id: true, dueAt: true, type: true, patient: { select: { fullName: true, phone: true } }, responsibleDoctor: doctorName },
      orderBy: { dueAt: "asc" },
      take: 25,
    }),
    tx.appointment.findMany({
      where: { clinicId, status: AppointmentStatus.NO_SHOW, startsAt: { gte: weekAgo, lt: end } },
      select: { id: true, startsAt: true, patient: { select: { fullName: true, phone: true } }, doctor: doctorName },
      orderBy: { startsAt: "desc" },
      take: 25,
    }),
  ]);

  const days = new Map<string, { date: string } & Record<DayOutcome, number>>();
  for (let offset = 0; offset < period; offset += 1) {
    const date = shiftDate(from, offset);
    days.set(date, { date, completed: 0, noShow: 0, cancelled: 0, scheduled: 0 });
  }
  const heat = new Map<string, number>();
  const perDoctor = new Map<string, { appointments: number; completed: number; noShows: number; cancelled: number }>();
  const totals = { appointments: 0, completed: 0, noShows: 0, cancelled: 0, newPatients, viaWhatsApp: 0 };

  for (const appointment of appointments) {
    const outcome = outcomeOf(appointment.status);
    const day = days.get(clinicLocalDate(appointment.startsAt, timezone));
    if (day) day[outcome] += 1;
    const doctor = perDoctor.get(appointment.doctorId) ?? { appointments: 0, completed: 0, noShows: 0, cancelled: 0 };
    perDoctor.set(appointment.doctorId, doctor);
    if (outcome === "cancelled") {
      totals.cancelled += 1;
      doctor.cancelled += 1;
      continue;
    }
    totals.appointments += 1;
    doctor.appointments += 1;
    if (outcome === "completed") { totals.completed += 1; doctor.completed += 1; }
    if (outcome === "noShow") { totals.noShows += 1; doctor.noShows += 1; }
    if (appointment.source === "WHATSAPP") totals.viaWhatsApp += 1;
    const local = localScheduleTime(appointment.startsAt, timezone);
    const key = `${local.weekday}:${Number(local.time.slice(0, 2))}`;
    heat.set(key, (heat.get(key) ?? 0) + 1);
  }

  const previousCount = (status?: AppointmentStatus) => previousAppointments
    .filter((row) => !status || row.status === status)
    .reduce((sum, row) => sum + row._count._all, 0);

  const nameOf = (doctor: { membership: { user: { displayName: string } } }) => doctor.membership.user.displayName;

  return {
    period,
    from,
    to,
    totals,
    previous: { appointments: previousCount(), completed: previousCount(AppointmentStatus.COMPLETED), newPatients: previousPatients },
    days: [...days.values()],
    heatmap: [...heat.entries()].map(([key, count]) => {
      const [weekday, hour] = key.split(":").map(Number);
      return { weekday, hour, count };
    }),
    doctors: doctors
      .filter((doctor) => doctor.membership.isActive || perDoctor.has(doctor.id))
      .map((doctor) => ({ id: doctor.id, name: nameOf(doctor), ...(perDoctor.get(doctor.id) ?? { appointments: 0, completed: 0, noShows: 0, cancelled: 0 }) }))
      .sort((a, b) => b.appointments - a.appointments || a.name.localeCompare(b.name)),
    followUps: followUps.map((entry) => ({
      id: entry.id,
      patientName: entry.patient.fullName,
      phone: entry.patient.phone,
      doctorName: nameOf(entry.responsibleDoctor),
      dueAt: entry.dueAt.toISOString(),
      type: entry.type,
      overdue: entry.dueAt < now,
    })),
    recentNoShows: noShows.map((entry) => ({
      id: entry.id,
      patientName: entry.patient.fullName,
      phone: entry.patient.phone,
      doctorName: nameOf(entry.doctor),
      startsAt: entry.startsAt.toISOString(),
    })),
  };
}
