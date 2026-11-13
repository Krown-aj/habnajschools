import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { studentDuplicateCheckSchema } from '@/lib/schemas/index';
import { findPotentialStudentDuplicates } from '@/lib/student-duplicates';
import { handleError, successResponse, UserRole, validateRequestBody, validateSession } from '@/lib/utils/api-helpers';

export async function POST(request: NextRequest): Promise<NextResponse> {
    try {
        const validation = await validateSession([UserRole.SUPER, UserRole.ADMIN]);
        if (validation.error) return validation.error;

        const bodyValidation = await validateRequestBody(request, studentDuplicateCheckSchema);
        if (bodyValidation.error) return bodyValidation.error;

        const matches = await findPotentialStudentDuplicates(prisma, bodyValidation.data!);
        const response = successResponse({ matches });
        response.headers.set('Cache-Control', 'private, no-store');
        return response;
    } catch (error) {
        return handleError(error, 'Failed to check for possible duplicate students');
    }
}
