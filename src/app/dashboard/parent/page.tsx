"use client";

import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useMemo, useCallback } from "react";
import { Users, UserCheck, UserX } from "lucide-react";

import CountChartContainer from "@/components/Charts/CountChartContainer";
import EventCalendarContainer from "@/components/Calendar/EventCalendarContainer";
import Announcements from "@/components/Events/Announcements";
import ImageView from "@/components/ImageView/ImageView";

import { DataTable } from "primereact/datatable";
import { Column } from "primereact/column";

import { useGetStudents } from "@/hooks/useStudents";
import type { Student as StudentType } from "@/generated/prisma";

interface StudentPreview extends StudentType {
    class?: { id?: string | null; name?: string | null } | null;
}

const Parent: React.FC = () => {
    const { data: session, status } = useSession();
    const router = useRouter();

    // Parent ID from session
    const parentId = session?.user?.id;

    // Fetch students via hook
    const { data: studentsData, isLoading, error } = useGetStudents({
        parentid: parentId || undefined,
    });

    // Map students and add fullname & className
    const students: StudentPreview[] = useMemo(() => {
        if (!studentsData) return [];

        return studentsData.map((s) => ({
            ...s,
            fullname: `${s.firstname ?? ""} ${s.othername ?? ""} ${s.surname ?? ""}`.replace(/\s+/g, " ").trim(),
            className: (s as any).class?.name ?? "Not assigned",
        }));
    }, [studentsData]);

    const studentsByGender = useMemo(() => {
        return Object.entries(
            students.reduce<Record<string, number>>((acc, s) => {
                const gender = s.gender || "Unknown";
                acc[gender] = (acc[gender] || 0) + 1;
                return acc;
            }, {})
        ).map(([gender, count]) => ({ gender, _count: { _all: count } }));
    }, [students]);

    const enrolledChildren = useMemo(
        () => students.filter((student) => student.active && student.enrollmentStatus === "ENROLLED").length,
        [students]
    );

    const studentsLeft = students.length - enrolledChildren;

    // Renderers
    const nameBody = useCallback(
        (row: StudentPreview) =>
            `${row.firstname ?? ""} ${row.othername ? row.othername + " " : ""}${row.surname ?? ""}`.trim(),
        []
    );

    const avatarBody = useCallback((row: StudentPreview) => {
        const displayName = `${row.firstname ?? ""} ${row.surname ?? ""}`.trim() || "Student";
        const placeholder = `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=0D8ABC&color=fff&size=128`;
        const avatarPath = row.avarta && row.avarta.trim() !== "" ? row.avarta : undefined;

        return (
            <div className="w-10 h-10 rounded-full overflow-hidden">
                <ImageView
                    path={avatarPath}
                    placeholder={placeholder}
                    className="w-10 h-10 rounded-full object-cover"
                    width={40}
                    height={40}
                    alt={displayName}
                    editable={false}
                />
            </div>
        );
    }, []);

    const statusBody = useCallback((row: StudentPreview) => {
        const enrolled = row.active && row.enrollmentStatus === "ENROLLED";
        return (
            <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${enrolled ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-700"}`}>
                {enrolled ? "Currently enrolled" : row.enrollmentStatus === "WITHDRAWN" ? "Withdrawn" : row.enrollmentStatus === "GRADUATED" ? "Graduated" : "Inactive"}
            </span>
        );
    }, []);

    // Redirect logic
    if (status === "loading" || isLoading) {
        return (
            <div className="flex items-center justify-center min-h-screen bg-gray-50">
                <div className="text-center">
                    <div className="animate-spin rounded-full h-16 w-16 border-b-2 border-blue-600 mx-auto mb-4" />
                    <p className="text-gray-600">Loading dashboard...</p>
                </div>
            </div>
        );
    }

    if (!session) {
        router.push("/auth/signin");
        return null;
    }

    if (session.user?.role !== "parent") {
        router.push(`/dashboard/${session.user?.role}`);
        return null;
    }

    const parentName = `${(session.user as any)?.firstname ?? ""} ${(session.user as any)?.surname ?? ""}`.trim() || session.user?.name || "Parent";
    const summaryCards = [
        { label: "Children linked", value: students.length, detail: "All child records", icon: Users, color: "text-blue-700", tint: "bg-blue-50" },
        { label: "Currently enrolled", value: enrolledChildren, detail: "Active at school", icon: UserCheck, color: "text-green-700", tint: "bg-green-50" },
        { label: "Students left", value: studentsLeft, detail: "Withdrawn or graduated", icon: UserX, color: "text-amber-700", tint: "bg-amber-50" },
    ];

    return (
        <section className="min-h-screen bg-gray-50 p-4 lg:p-6">
            <div className="mx-auto max-w-7xl space-y-6">
                <header className="rounded-2xl bg-white p-5 shadow-sm sm:p-6">
                    <div className="flex items-center gap-4">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white">
                            <Users size={24} />
                        </div>
                        <div>
                            <h1 className="text-2xl font-bold text-gray-900 sm:text-3xl">Welcome, {parentName}</h1>
                            <p className="mt-1 text-sm text-gray-600">A clear overview of your children and school updates.</p>
                        </div>
                    </div>
                </header>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {summaryCards.map(({ label, value, detail, icon: Icon, color, tint }) => (
                        <article key={label} className="flex items-center gap-4 rounded-2xl bg-white p-5 shadow-sm">
                            <div className={`flex h-12 w-12 items-center justify-center rounded-xl ${tint} ${color}`}><Icon size={23} /></div>
                            <div>
                                <p className="text-sm font-medium text-gray-500">{label}</p>
                                <p className="text-2xl font-bold text-gray-900">{value}</p>
                                <p className="text-xs text-gray-500">{detail}</p>
                            </div>
                        </article>
                    ))}
                </div>

                {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">Could not load your children. Please refresh the page and try again.</div>}

                <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-3">
                    <div className="space-y-6 xl:col-span-2">
                        <section className="rounded-2xl bg-white p-4 shadow-sm sm:p-5">
                            <div className="mb-4">
                                <h2 className="text-lg font-semibold text-gray-900">Your children</h2>
                                <p className="text-sm text-gray-500">Student records linked to your account.</p>
                            </div>
                            <DataTable value={students} paginator rows={5} responsiveLayout="scroll" emptyMessage="No student records are linked to your account.">
                                <Column body={avatarBody} header="" style={{ width: 72 }} />
                                <Column field="admissionnumber" header="Admission" sortable />
                                <Column header="Name" body={nameBody} sortable />
                                <Column field="className" header="Class" sortable />
                                <Column header="Status" body={statusBody} />
                            </DataTable>
                        </section>
                        <section className="overflow-hidden rounded-2xl bg-white p-4 shadow-sm sm:p-5">
                            <CountChartContainer data={studentsByGender} />
                        </section>
                    </div>

                    <aside className="space-y-6">
                        <section className="overflow-hidden rounded-2xl bg-white p-4 shadow-sm sm:p-5">
                            <EventCalendarContainer searchParams={{ parentid: parentId ?? "" }} />
                        </section>
                        <section className="overflow-hidden rounded-2xl bg-white p-4 shadow-sm sm:p-5">
                            <Announcements />
                        </section>
                    </aside>
                </div>
            </div>
        </section>
    );
};

export default Parent;
