import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { validateSession, handleError, successResponse, UserRole } from "@/lib/utils/api-helpers";
import { normalizeTermName } from "@/lib/utils";

/**
 * helper: convert integer position to ordinal string
 * 1 -> 1st, 2 -> 2nd, 3 -> 3rd, 4 -> 4th, 11->11th, 12->12th, 13->13th etc.
 */
function ordinal(n: number): string {
    const s = ["th", "st", "nd", "rd"];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * helper: compute remark text from average and passMark (if present).
 * returns a supportive / sensitive remark string.
 *
 * Logic:
 *  - Excellent / Very Good -> warm, encouraging praise.
 *  - Good / Pass -> encouraging, focus on improvement.
 *  - Pass -> cautious but motivating guidance.
 *  - Fail / Below pass -> gentle, constructive encouragement and suggestion to seek help.
 *
 * If passMark provided and student is below it an extra gentle suggestion is appended.
 */
function generateRemark(average: number, passMark?: number | null): string {
    const avg = Number(average ?? 0);

    let baseRemark = "Keep working hard.";

    if (avg >= 70) {
        baseRemark = "Excellent work — keep aiming higher.";
    } else if (avg >= 60) {
        baseRemark = "Very good — stay consistent and improve steadily.";
    } else if (avg >= 50) {
        baseRemark = "Good effort — focus on practice to reach the next band.";
    } else if (avg >= 40) {
        baseRemark = "Pass — maintain effort and strengthen weak areas.";
    } else if (avg >= 35) {
        baseRemark = "Fair — you're close, review difficult topics regularly.";
    } else {
        baseRemark = "Needs improvement — seek support and practise consistently.";
    }

    if (typeof passMark === "number" && avg < passMark) {
        return `${baseRemark} Note: below pass mark (${passMark}); get guidance and work on key areas.`;
    }

    return baseRemark;
}

function isPrimaryOrNurserySection(section?: string | null): boolean {
    const normalizedSection = String(section ?? "").trim().toLowerCase();
    return normalizedSection === "primary" || normalizedSection === "nursery";
}

function getHeadTeacherRemark(average: number, term?: string | null, section?: string | null): string {
    const isThirdTerm = normalizeTermName(term) === "third";

    if (isThirdTerm && isPrimaryOrNurserySection(section)) {
        return average >= 40 ? "Promoted" : "Demoted";
    }

    return generateRemark(average);
}

type PreviousTermAverages = {
    firstTermAverage: number | null;
    secondTermAverage: number | null;
};

function calculateCurrentAverageFromGrades(grades: Array<{ score?: number | null }>): number {
    const numericScores = grades
        .map((grade) => Number(grade?.score ?? 0))
        .filter((value) => Number.isFinite(value));

    if (numericScores.length === 0) return 0;

    return numericScores.reduce((sum, value) => sum + value, 0) / numericScores.length;
}

function calculateEffectiveAverage(
    currentAverageScore: number,
    previousAverages?: PreviousTermAverages | null
): number {
    const firstTermAverage = Number(previousAverages?.firstTermAverage ?? 0);
    const secondTermAverage = Number(previousAverages?.secondTermAverage ?? 0);
    const priorValues = [firstTermAverage, secondTermAverage].filter((value) => Number.isFinite(value) && value !== 0);

    if (priorValues.length === 0) return currentAverageScore;

    return (priorValues.reduce((sum, value) => sum + value, 0) + currentAverageScore) / (priorValues.length + 1);
}

type GenerateBody = {
    gradingId: string;
    classId?: string;
};

/**
 * GET /api/results
 * Query:
 *  - gradingId (optional)
 *  - classId (optional)
 *  - studentId (optional)
 *
 * Permissions:
 *  - SUPER/ADMIN/MANAGEMENT => access all
 *  - TEACHER => access only to their classes
 *  - STUDENT => access only own results
 *  - PARENT => access to their children
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
    try {
        // validate session and get user info from helper
        const validation = await validateSession([
            UserRole.SUPER,
            UserRole.ADMIN,
            UserRole.MANAGEMENT,
            UserRole.TEACHER,
            UserRole.STUDENT,
            UserRole.PARENT,
        ]);
        if (validation.error) return validation.error;
        const user = (validation as any).session.user;
        const userRole = validation?.userRole;

        const url = new URL(request.url);
        const gradingId = url.searchParams.get("gradingId") ?? undefined;
        const classId = url.searchParams.get("classId") ?? undefined;
        const studentId = url.searchParams.get("studentId") ?? undefined;

        // Build base where clause according to role
        const where: any = {};
        if (gradingId) where.gradingId = gradingId;
        if (classId) where.classId = classId;
        if (studentId) where.studentId = studentId;

        // Role-specific restrictions
        if (userRole === UserRole.TEACHER) {
            const [formMasterClasses, taughtLessons] = await Promise.all([
                prisma.class.findMany({ where: { formmasterid: user.id }, select: { id: true } }),
                prisma.lesson.findMany({ where: { teacherid: user.id }, select: { classid: true } }),
            ]);
            const assignedClassIds = [...new Set([
                ...formMasterClasses.map(({ id }) => id),
                ...taughtLessons.map(({ classid }) => classid),
            ])];
            if (assignedClassIds.length === 0) {
                return successResponse([]);
            }
            where.classId = classId ? { equals: classId, in: assignedClassIds } : { in: assignedClassIds };
        } else if (userRole === UserRole.STUDENT) {
            if (!studentId || studentId !== user.id) {
                return NextResponse.json({ error: "Unauthorized Access - You can't access this record" }, { status: 403 });
            }
        } else if (userRole === UserRole.PARENT) {
            const children = await prisma.student.findMany({
                where: { parentid: user.id },
                select: { id: true },
            });
            const childIds = children.map(({ id }) => id);
            if (childIds.length === 0) return successResponse([]);
            where.studentId = studentId ? { equals: studentId, in: childIds } : { in: childIds };
        }

        // Fetch report cards
        let reportCards = await prisma.reportCard.findMany({
            where,
            include: {
                student: {
                    select: {
                        id: true,
                        admissionnumber: true,
                        firstname: true,
                        othername: true,
                        surname: true,
                        avarta: true,
                        active: true,
                        enrollmentStatus: true,
                    },
                },
                class: { select: { id: true, name: true, section: true, } },
                grading: { select: { id: true, title: true, session: true, term: true } },
            },
            orderBy: [{ classId: "asc" }, { classPosition: "asc" }],
        });

        if (!reportCards || reportCards.length === 0) {
            return successResponse([]);
        }

        // Collect ids to batch fetch related data
        const gradingIds = Array.from(new Set(reportCards.map((r) => r.grading.id)));
        const classIds = Array.from(new Set(reportCards.map((r) => r.class.id)));
        const eligibleGradeRows = await prisma.studentGrade.findMany({
            where: {
                gradingId: { in: gradingIds },
                classId: { in: classIds },
                student: { active: true, enrollmentStatus: "ENROLLED" },
            },
            select: { studentId: true, classId: true, gradingId: true },
        });
        const eligibleGradePairs = new Set(eligibleGradeRows.map((row) => `${row.studentId}:${row.classId}:${row.gradingId}`));
        const studentsByClassAndGrading = new Map<string, Set<string>>();
        for (const row of eligibleGradeRows) {
            const key = `${row.classId}:${row.gradingId}`;
            const ids = studentsByClassAndGrading.get(key) ?? new Set<string>();
            ids.add(row.studentId);
            studentsByClassAndGrading.set(key, ids);
        }
        reportCards = reportCards.filter((card) =>
            card.student.active && card.student.enrollmentStatus === "ENROLLED" &&
            eligibleGradePairs.has(`${card.student.id}:${card.class.id}:${card.grading.id}`)
        );
        if (reportCards.length === 0) return successResponse([]);
        const studentIds = Array.from(new Set(reportCards.map((r) => r.student.id)));

        const currentGrading = gradingId
            ? await prisma.grading.findUnique({
                where: { id: gradingId },
                include: { gradingPolicy: true },
            })
            : null;
        const passMark = currentGrading?.gradingPolicy?.passMark ?? null;
        const isThirdTerm = normalizeTermName(currentGrading?.term) === "third";
        const previousTermAveragesByStudent = new Map<string, PreviousTermAverages>();

        if (isThirdTerm && currentGrading && studentIds.length > 0) {
            const priorTermReportCards = await prisma.reportCard.findMany({
                where: {
                    studentId: { in: studentIds },
                    grading: { session: currentGrading.session },
                    NOT: { gradingId: currentGrading.id },
                },
                select: {
                    studentId: true,
                    averageScore: true,
                    grading: { select: { term: true } },
                },
            });

            for (const card of priorTermReportCards) {
                const average = typeof card.averageScore === "number" ? Number(card.averageScore) : null;
                if (average === null) continue;
                const termName = normalizeTermName(card.grading?.term);
                const existing = previousTermAveragesByStudent.get(card.studentId) ?? {
                    firstTermAverage: null,
                    secondTermAverage: null,
                };

                if (termName === "first" && existing.firstTermAverage === null) {
                    existing.firstTermAverage = average;
                } else if (termName === "second" && existing.secondTermAverage === null) {
                    existing.secondTermAverage = average;
                }

                previousTermAveragesByStudent.set(card.studentId, existing);
            }

            const priorGradings = await prisma.grading.findMany({
                where: {
                    session: currentGrading.session,
                    NOT: { id: currentGrading.id },
                },
                select: { id: true, term: true },
            });

            if (priorGradings.length > 0) {
                const priorStudentGrades = await prisma.studentGrade.findMany({
                    where: {
                        gradingId: { in: priorGradings.map((grading) => grading.id) },
                        studentId: { in: studentIds },
                    },
                    select: {
                        studentId: true,
                        gradingId: true,
                        score: true,
                    },
                });

                for (const grading of priorGradings) {
                    const termName = normalizeTermName(grading.term);
                    const totals = new Map<string, { total: number; count: number }>();

                    for (const studentGrade of priorStudentGrades) {
                        if (studentGrade.gradingId !== grading.id) continue;
                        const current = totals.get(studentGrade.studentId) ?? { total: 0, count: 0 };
                        current.total += Number(studentGrade.score ?? 0);
                        current.count += 1;
                        totals.set(studentGrade.studentId, current);
                    }

                    for (const [studentId, stat] of totals.entries()) {
                        if (stat.count === 0) continue;
                        const average = stat.total / stat.count;
                        const existing = previousTermAveragesByStudent.get(studentId) ?? {
                            firstTermAverage: null,
                            secondTermAverage: null,
                        };

                        if (termName === "first" && existing.firstTermAverage === null) {
                            existing.firstTermAverage = average;
                        } else if (termName === "second" && existing.secondTermAverage === null) {
                            existing.secondTermAverage = average;
                        }

                        previousTermAveragesByStudent.set(studentId, existing);
                    }
                }
            }
        }

        // Batch fetch studentGrades for these students & grading(s)
        const studentGrades = await prisma.studentGrade.findMany({
            where: {
                gradingId: gradingId ?? undefined,
                studentId: { in: studentIds },
            },
            select: {
                id: true,
                studentId: true,
                subjectId: true,
                score: true,
                grade: true,
                remark: true,
                subjectPosition: true,
                classId: true,
            },
        });

        // Fetch subject names for subjects referenced in studentGrades
        const subjectIds = Array.from(new Set(studentGrades.map((g) => g.subjectId)));
        const subjects = subjectIds.length > 0 ? await prisma.subject.findMany({
            where: { id: { in: subjectIds } },
            select: { id: true, name: true },
        }) : [];

        const subjectById = new Map(subjects.map((s) => [s.id, s.name]));

        // Batch fetch studentAssessments (scores for assessments per student+subject+grading)
        const studentAssessments = await prisma.studentAssessment.findMany({
            where: {
                gradingId: gradingId ?? undefined,
                studentId: { in: studentIds },
            },
            select: {
                id: true,
                studentId: true,
                subjectId: true,
                score: true,
                assessment: { select: { id: true, name: true } },
            },
        });

        // Batch fetch studentTraits
        const studentTraits = await prisma.studentTrait.findMany({
            where: {
                gradingId: gradingId ?? undefined,
                studentId: { in: studentIds },
            },
            select: {
                id: true,
                studentId: true,
                score: true,
                remark: true,
                trait: { select: { id: true, name: true, category: true } },
            },
        });

        // Now assemble payload grouped by class
        // For each class found in reportCards produce one object { session, term, class, gradings: [...] }
        const classesMap = new Map<string, { id: string; name: string; section: string | null }>();
        reportCards.forEach((rc) => {
            classesMap.set(rc.class.id, { id: rc.class.id, name: rc.class.name, section: rc.class.section });
        });

        const payload: Array<any> = [];

        for (const [clsId, clsMeta] of classesMap.entries()) {
            // pick reportCards for this class
            const cardsForClass = reportCards.filter((rc) => rc.class.id === clsId);

            // all cards in this class should share the same grading info
            const gradingGroups = new Map<string, { session: string | null; term: string | null; gradings: any[] }>();

            for (const rc of cardsForClass) {
                const gId = rc.grading.id;
                if (!gradingGroups.has(gId)) {
                    gradingGroups.set(gId, {
                        session: rc.grading.session ?? null,
                        term: rc.grading.term ?? null,
                        gradings: [],
                    });
                }

                // find grades (subjects) for this student + grading
                const gradesForStudent = studentGrades.filter((sg) => sg.studentId === rc.student.id && sg.classId === rc.class.id);
                // Map each studentGrade to subject object including assessments
                const subjectsForStudent = gradesForStudent.map((sg) => {
                    const subjectName = subjectById.get(sg.subjectId) ?? null;
                    // assessments for this student & subject
                    const assessmentsForThisSubject = studentAssessments
                        .filter((sa) => sa.studentId === rc.student.id && sa.subjectId === sg.subjectId)
                        .map((sa) => ({
                            name: sa.assessment?.name ?? null,
                            score: sa.score,
                        }));

                    return {
                        name: subjectName,
                        score: sg.score,
                        grade: sg.grade,
                        remark: sg.remark,
                        subjectPosition: sg.subjectPosition ?? null,
                        assessments: assessmentsForThisSubject,
                    };
                }).sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), undefined, { sensitivity: "base" }));

                // traits for this student & grading
                const traitsForStudent = studentTraits
                    .filter((st) => st.studentId === rc.student.id)
                    .map((st) => ({
                        name: st.trait?.name ?? null,
                        score: st.score,
                        category: st.trait?.category ?? null,
                        remark: st.remark ?? null,
                    }));

                const currentAverageScore = calculateCurrentAverageFromGrades(gradesForStudent);
                const effectiveAverageScore = isThirdTerm
                    ? calculateEffectiveAverage(currentAverageScore, previousTermAveragesByStudent.get(rc.student.id))
                    : currentAverageScore;

                const computedRemark = isThirdTerm
                    ? getHeadTeacherRemark(effectiveAverageScore, currentGrading?.term, rc.class.section)
                    : generateRemark(effectiveAverageScore, passMark ?? undefined);
                const computedFormmasterRemark = isThirdTerm && isPrimaryOrNurserySection(rc.class.section)
                    ? computedRemark
                    : null;

                // Build the student-level grades object
                const gradesObj = {
                    subjects: subjectsForStudent,
                    traits: traitsForStudent,
                    totalScore: rc.totalScore ?? 0,
                    averageScore: effectiveAverageScore,
                    classPosition: rc.classPosition ?? null,
                    formmasterRemark: computedFormmasterRemark,
                    remark: computedRemark,
                };

                // push student (grading) entry
                gradingGroups.get(gId)!.gradings.push({
                    admissionnumber: rc.student.admissionnumber,
                    studentId: rc.student.id,
                    firstname: rc.student.firstname,
                    surname: rc.student.surname,
                    othername: rc.student.othername,
                    avarta: rc.student.avarta,
                    grades: gradesObj,
                });
            }

            // Keep persisted cohort positions: parent/student requests only return their own
            // report cards, so ranking their filtered result list would incorrectly make
            // every child first in a one-student class.
            for (const [gId, group] of gradingGroups.entries()) {
                payload.push({
                    session: group.session,
                    term: group.term,
                    class: {
                        id: clsMeta.id,
                        name: clsMeta.name,
                        section: clsMeta.section,
                        studentCount: studentsByClassAndGrading.get(`${clsId}:${gId}`)?.size ?? 0,
                    },
                    gradings: group.gradings,
                });
            }
        }

        return successResponse(payload);

    } catch (error) {
        return handleError(error, "Failed to fetch report cards");
    }
}


/**
 * POST /api/results
 * Body: { gradingId, classId? }
 *
 * Generate report cards for the grading.
 * If classId omitted, generate for ALL classes.
 * Only SUPER/ADMIN/MANAGEMENT allowed to generate.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
    try {
        const validation = await validateSession([UserRole.SUPER, UserRole.ADMIN, UserRole.MANAGEMENT]);
        if (validation.error) return validation.error;

        const body = (await request.json().catch(() => null)) as GenerateBody | null;
        if (!body || !body.gradingId) {
            return NextResponse.json({ error: "gradingId is required" }, { status: 400 });
        }
        const { gradingId, classId } = body;

        // verify grading exists and load gradingPolicy to get passMark
        const grading = await prisma.grading.findUnique({
            where: { id: gradingId },
            include: { gradingPolicy: true },
        });
        if (!grading) return NextResponse.json({ error: "Grading not found" }, { status: 404 });
        const passMark = grading.gradingPolicy?.passMark ?? null;
        const isThirdTerm = normalizeTermName(grading.term) === "third";

        // Determine classes to process
        let classesToProcess: string[] = [];
        if (classId) {
            // ensure class exists
            const cls = await prisma.class.findUnique({ where: { id: classId }, select: { id: true, section: true } });
            if (!cls) return NextResponse.json({ error: "Class not found" }, { status: 404 });
            if (grading.section && cls.section?.toLocaleLowerCase() !== grading.section.toLocaleLowerCase() && !(grading.section.toLocaleLowerCase() === "primary" && cls.section?.toLocaleLowerCase() === "nursery")) {
                return NextResponse.json({ error: "Selected class is outside this grading section" }, { status: 400 });
            }
            classesToProcess = [classId];
        } else {
            const allowedSections = grading.section?.toLocaleLowerCase() === "primary"
                ? ["primary", "nursery"]
                : grading.section ? [grading.section] : null;
            const allClasses = await prisma.class.findMany({
                where: allowedSections ? { OR: allowedSections.map((section) => ({ section: { equals: section, mode: "insensitive" as const } })) } : {},
                select: { id: true },
            });
            classesToProcess = allClasses.map((c) => c.id);
            if (classesToProcess.length === 0) {
                return NextResponse.json({ error: "No classes found to generate report cards for" }, { status: 404 });
            }
        }

        // Only issue report cards for active, enrolled students with at least one
        // saved subject grade for this grading in their current class.
        const grades = await prisma.studentGrade.findMany({
            where: { gradingId, classId: { in: classesToProcess } },
            select: { studentId: true, score: true, subjectId: true, classId: true },
        });
        const gradedPairs = new Set(grades.map((grade) => `${grade.studentId}:${grade.classId}`));
        const studentsInClasses = await prisma.student.findMany({
            where: {
                classid: { in: classesToProcess },
                active: true,
                enrollmentStatus: "ENROLLED",
                id: { in: [...new Set(grades.map((grade) => grade.studentId))] },
            },
            select: { id: true, admissionnumber: true, firstname: true, othername: true, surname: true, classid: true },
        });
        const studentsWithGrades = studentsInClasses.filter((student) => gradedPairs.has(`${student.id}:${student.classid}`));

        const classesMeta = await prisma.class.findMany({
            where: { id: { in: classesToProcess } },
            select: { id: true, section: true },
        });
        const classSectionById = new Map(classesMeta.map((cls) => [cls.id, cls.section ?? ""]));

        const previousTermAveragesByStudent = new Map<string, PreviousTermAverages>();
        if (isThirdTerm) {
            const studentIds = studentsWithGrades.map((student) => student.id);
            const priorTermReportCards = await prisma.reportCard.findMany({
                where: {
                    studentId: { in: studentIds },
                    grading: { session: grading.session },
                    NOT: { gradingId },
                },
                select: {
                    studentId: true,
                    averageScore: true,
                    grading: { select: { term: true } },
                },
            });

            for (const card of priorTermReportCards) {
                const average = typeof card.averageScore === "number" ? Number(card.averageScore) : null;
                if (average === null) continue;
                const termName = normalizeTermName(card.grading?.term);
                const existing = previousTermAveragesByStudent.get(card.studentId) ?? {
                    firstTermAverage: null,
                    secondTermAverage: null,
                };

                if (termName === "first" && existing.firstTermAverage === null) {
                    existing.firstTermAverage = average;
                } else if (termName === "second" && existing.secondTermAverage === null) {
                    existing.secondTermAverage = average;
                }

                previousTermAveragesByStudent.set(card.studentId, existing);
            }

            const priorGradings = await prisma.grading.findMany({
                where: {
                    session: grading.session,
                    NOT: { id: gradingId },
                },
                select: { id: true, term: true },
            });

            if (priorGradings.length > 0) {
                const priorStudentGrades = await prisma.studentGrade.findMany({
                    where: {
                        gradingId: { in: priorGradings.map((priorGrading) => priorGrading.id) },
                        studentId: { in: studentIds },
                    },
                    select: {
                        studentId: true,
                        gradingId: true,
                        score: true,
                    },
                });

                for (const priorGrading of priorGradings) {
                    const termName = normalizeTermName(priorGrading.term);
                    const totals = new Map<string, { total: number; count: number }>();

                    for (const studentGrade of priorStudentGrades) {
                        if (studentGrade.gradingId !== priorGrading.id) continue;
                        const current = totals.get(studentGrade.studentId) ?? { total: 0, count: 0 };
                        current.total += Number(studentGrade.score ?? 0);
                        current.count += 1;
                        totals.set(studentGrade.studentId, current);
                    }

                    for (const [studentId, stat] of totals.entries()) {
                        if (stat.count === 0) continue;
                        const average = stat.total / stat.count;
                        const existing = previousTermAveragesByStudent.get(studentId) ?? {
                            firstTermAverage: null,
                            secondTermAverage: null,
                        };

                        if (termName === "first" && existing.firstTermAverage === null) {
                            existing.firstTermAverage = average;
                        } else if (termName === "second" && existing.secondTermAverage === null) {
                            existing.secondTermAverage = average;
                        }

                        previousTermAveragesByStudent.set(studentId, existing);
                    }
                }
            }
        }

        // Compute totals per student and class for this grading.
        const totals = new Map<string, { total: number; count: number }>();
        for (const g of grades) {
            const key = `${g.studentId}:${g.classId}`;
            const s = totals.get(key) ?? { total: 0, count: 0 };
            s.total += Number(g.score ?? 0);
            s.count += 1;
            totals.set(key, s);
        }

        // Build create payloads per class
        const createPayloadAll: Array<{
            totalScore: number;
            averageScore: number;
            classPosition: string | null;
            remark: string | null;
            formmasterRemark: string | null;
            studentId: string;
            classId: string;
            gradingId: string;
        }> = [];

        for (const clsId of classesToProcess) {
            const studentsOfClass = studentsWithGrades.filter((s) => s.classid === clsId);
            if (!studentsOfClass.length) continue;

            const cardsForClass = studentsOfClass.map((stu) => {
                const stat = totals.get(`${stu.id}:${clsId}`);
                const totalScore = stat ? stat.total : 0;
                const currentAverageScore = stat && stat.count > 0 ? stat.total / stat.count : 0;
                const section = classSectionById.get(clsId) ?? "";
                const shouldUseCumulativeAverage = isThirdTerm;
                const previousAverages = shouldUseCumulativeAverage
                    ? previousTermAveragesByStudent.get(stu.id) ?? { firstTermAverage: null, secondTermAverage: null }
                    : { firstTermAverage: null, secondTermAverage: null };
                const averageScore = shouldUseCumulativeAverage
                    ? calculateEffectiveAverage(currentAverageScore, previousAverages)
                    : currentAverageScore;
                const remark = isThirdTerm
                    ? getHeadTeacherRemark(averageScore, grading.term, section)
                    : generateRemark(averageScore, passMark ?? undefined);
                return {
                    totalScore,
                    averageScore,
                    classPosition: null as string | null,
                    remark,
                    formmasterRemark: isThirdTerm && (section === "primary" || section === "nursery") ? remark : null,
                    studentId: stu.id,
                    classId: clsId,
                    gradingId,
                };
            });

            // compute positions for this class (desc). ties get same position number (1,2,2,4)
            const sorted = [...cardsForClass].sort((a, b) => b.averageScore - a.averageScore);
            const positions: Record<string, number> = {};
            let pos = 0;
            let lastScore: number | null = null;
            for (let i = 0; i < sorted.length; i++) {
                const sc = sorted[i].averageScore;
                if (lastScore === null || sc !== lastScore) {
                    pos = i + 1;
                }
                positions[sorted[i].studentId] = pos;
                lastScore = sc;
            }

            // attach ordinal position strings
            for (const c of cardsForClass) {
                const p = positions[c.studentId];
                c.classPosition = typeof p === "number" ? ordinal(p) : null;
                createPayloadAll.push({
                    totalScore: c.totalScore,
                    averageScore: c.averageScore,
                    classPosition: c.classPosition,
                    remark: c.remark,
                    formmasterRemark: c.formmasterRemark,
                    studentId: c.studentId,
                    classId: c.classId,
                    gradingId: c.gradingId,
                });
            }
        }

        // Persist: delete existing report cards for these classes & grading; bulk create new ones
        const result = await prisma.$transaction(
            async (tx) => {
                // delete existing reportcards for the grading across the classes
                await tx.reportCard.deleteMany({
                    where: {
                        gradingId,
                        classId: { in: classesToProcess },
                    },
                });

                if (createPayloadAll.length > 0) {
                    // createMany in bulk
                    await tx.reportCard.createMany({
                        data: createPayloadAll,
                        skipDuplicates: true,
                    });
                }

                // fetch and return the created reportCards with relations for the classes processed
                const created = await tx.reportCard.findMany({
                    where: { gradingId, classId: { in: classesToProcess } },
                    include: {
                        student: { select: { id: true, admissionnumber: true, firstname: true, othername: true, surname: true, avarta: true } },
                        grading: { select: { id: true, title: true, session: true, term: true } },
                        class: { select: { id: true, name: true } },
                    },
                    orderBy: [{ classId: "asc" }, { classPosition: "asc" }],
                });

                return created;
            },
            { timeout: 30000 }
        );

        return successResponse(result);
    } catch (error) {
        return handleError(error, "Failed to generate report cards");
    }
}

/**
 * DELETE /api/report-cards?ids=...
 * Bulk delete by ids
 */
export async function DELETE(request: NextRequest): Promise<NextResponse> {
    try {
        const validation = await validateSession([UserRole.SUPER, UserRole.ADMIN, UserRole.MANAGEMENT]);
        if (validation.error) return validation.error;

        const url = new URL(request.url);
        const ids = url.searchParams.getAll("ids");
        if (!ids || ids.length === 0) {
            return NextResponse.json({ error: "No IDs provided" }, { status: 400 });
        }

        const result = await prisma.reportCard.deleteMany({ where: { id: { in: ids } } });

        return successResponse({ deleted: result.count, message: `Deleted ${result.count} report cards` });
    } catch (error) {
        return handleError(error, "Failed to delete report cards");
    }
}
