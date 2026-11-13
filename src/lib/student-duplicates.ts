import type { PrismaClient } from '@/generated/prisma';
import type { StudentDuplicateCheckSchema } from '@/lib/schemas/index';

type StudentReader = Pick<PrismaClient, 'student'>;

export async function findPotentialStudentDuplicates(
    db: StudentReader,
    input: StudentDuplicateCheckSchema,
) {
    const birthday = input.birthday instanceof Date ? input.birthday : new Date(input.birthday);
    const dayStart = new Date(Date.UTC(birthday.getUTCFullYear(), birthday.getUTCMonth(), birthday.getUTCDate()));
    const from = new Date(dayStart);
    from.setUTCDate(from.getUTCDate() - 1);
    const until = new Date(dayStart);
    until.setUTCDate(until.getUTCDate() + 2);

    return db.student.findMany({
        where: {
            firstname: { equals: input.firstname.trim(), mode: 'insensitive' },
            surname: { equals: input.surname.trim(), mode: 'insensitive' },
            birthday: { gte: from, lt: until },
        },
        select: {
            id: true,
            admissionnumber: true,
            firstname: true,
            othername: true,
            surname: true,
            birthday: true,
            enrollmentStatus: true,
            class: { select: { name: true } },
            parent: { select: { firstname: true, surname: true } },
        },
        orderBy: [{ admissiondate: 'desc' }, { id: 'asc' }],
        take: 10,
    });
}
