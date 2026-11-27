import { connection } from "next/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ClinicRole } from "@prisma/client";
import { AuthenticationError, requireClinicUser } from "@/lib/auth";
import { withClinic } from "@/lib/tenant-db";
import { loadDashboard, parsePeriod } from "@/lib/dashboard";
import BrandLogo from "@/components/brand-logo";
import ClinicDashboard from "@/components/clinic-dashboard";
import "./dashboard.css";

export const instant = false;
export const metadata = { title: "Dashboard | Practice Up" };

export default async function DashboardPage({ searchParams }: PageProps<"/dashboard">) {
  await connection();
  let context;
  try {
    context = await requireClinicUser();
  } catch (error) {
    if (error instanceof AuthenticationError && error.status === 401) redirect("/login");
    throw error;
  }
  // Doctors have their own workspace; the clinic-wide numbers are for the front desk and admins.
  if (context.role === ClinicRole.DOCTOR) redirect("/");

  const period = parsePeriod((await searchParams).days);
  const { clinicName, data } = await withClinic(context, async (tx) => {
    const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: context.clinicId }, select: { name: true, timezone: true } });
    return {
      clinicName: clinic.name,
      data: { ...(await loadDashboard(tx, { clinicId: context.clinicId, timezone: clinic.timezone, period })), timezone: clinic.timezone },
    };
  }, { timeout: 20_000 });

  return (
    <main className="live-workspace">
      <header className="live-header">
        <div className="live-brand"><span><BrandLogo /><small>{clinicName}</small></span></div>
        <nav className="live-account" aria-label="Workspace">
          <Link className="button button-quiet" href="/">Workspace</Link>
          <span className="live-role">{context.role.toLowerCase()}</span>
          <form action="/auth/sign-out" method="post"><button className="button button-quiet" type="submit">Sign out</button></form>
        </nav>
      </header>
      <div className="live-body">
        <ClinicDashboard data={data} />
      </div>
    </main>
  );
}
