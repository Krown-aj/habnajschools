
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { z } from "zod";
import {
    validateSession,
    validateRequestBody,
    handleError,
    successResponse,
    checkResourceExists,
    UserRole,
} from "@/lib/utils/api-helpers";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * Request body shape:
 * {
 *   userId: string,      // the id of the user whose password will be changed
 *   role: 'super'|'admin'|'teacher'|'student'|'parent',
 *   oldPassword?: string, // required when changing own password
 *   newPassword: string
 * }
 */
const changePasswordSchema = z.object({
    userId: z.string().min(1),
    role: z.enum(["super", "admin", "teacher", "student", "parent"]),
    oldPassword: z.string().optional(),
    newPassword: z.string().min(12, "New password must be at least 12 characters").optional(),
    resetToDefault: z.boolean().optional().default(false),
}).refine((body) => body.resetToDefault || Boolean(body.newPassword), {
    message: "Choose a new password.",
    path: ["newPassword"],
});

type ChangePasswordBody = z.infer<typeof changePasswordSchema>;

export async function POST(request: NextRequest) {
    try {
        const validation = await validateSession();
        if (validation.error) return validation.error;

        const { session, userRole: sessionUserRole } = validation;

        const rateLimit = await checkRateLimit("change-password", session!.user.id, 5, 10 * 60);
        if (!rateLimit.success && rateLimit.reason === "unavailable") {
            return NextResponse.json({ error: "Password service temporarily unavailable" }, { status: 503 });
        }
        if (!rateLimit.success) {
            return NextResponse.json(
                { error: "Too many password change attempts. Please try again later." },
                { status: 429, headers: { "Retry-After": "600" } }
            );
        }

        // Validate request body
        const bodyValidation = await validateRequestBody(request, changePasswordSchema);
        if (bodyValidation.error) return bodyValidation.error;

        const { userId, role, oldPassword, newPassword, resetToDefault } = bodyValidation.data as ChangePasswordBody;

        // Helper: select model based on role
        const getModel = (r: ChangePasswordBody["role"]) => {
            switch (r) {
                case "admin":
                case "super":
                    return { model: prisma.administration, name: "Administrator" };
                case "teacher":
                    return { model: prisma.teacher, name: "Teacher" };
                case "student":
                    return { model: prisma.student, name: "Student" };
                case "parent":
                    return { model: prisma.parent, name: "Parent" };
                default:
                    return null;
            }
        };

        const modelInfo = getModel(role);
        if (!modelInfo) {
            return NextResponse.json({ error: "Invalid role" }, { status: 400 });
        }

        const isChangingOthers = session!.user.id !== userId;

        // Bind self-service changes to the authenticated account type. Without
        // this check, a caller could pair their own ID with another model role.
        if (!isChangingOthers && sessionUserRole !== role) {
            return NextResponse.json({ error: "Access denied" }, { status: 403 });
        }

        // Ensure resource exists
        const resourceCheck = await checkResourceExists(modelInfo.model, userId, `${modelInfo.name} not found`);
        if (resourceCheck.error) return resourceCheck.error;

        // Fetch current record (we need the hashed password when user is changing their own password)
        const current = await (modelInfo.model as any).findUnique({ where: { id: userId }, select: { id: true, password: true } });

        if (!current) {
            return NextResponse.json({ error: `${modelInfo.name} not found` }, { status: 404 });
        }

        if (isChangingOthers) {
            if (!resetToDefault || ![UserRole.SUPER, UserRole.ADMIN].includes(sessionUserRole)) {
                return NextResponse.json({ error: "Access denied" }, { status: 403 });
            }

            if (role === "admin" || role === "super") {
                if (sessionUserRole !== UserRole.SUPER) {
                    return NextResponse.json({ error: "Only a super admin can reset admin passwords." }, { status: 403 });
                }
                const targetAdmin = await prisma.administration.findUnique({ where: { id: userId }, select: { role: true } });
                if (!targetAdmin || targetAdmin.role !== "Admin") {
                    return NextResponse.json({ error: "A super admin cannot reset another super admin password." }, { status: 403 });
                }
            } else if (!["teacher", "student", "parent"].includes(role)) {
                return NextResponse.json({ error: "Access denied" }, { status: 403 });
            }
        } else if (sessionUserRole !== role) {
            return NextResponse.json({ error: "Access denied" }, { status: 403 });
        }

        if (!isChangingOthers) {
            if (!oldPassword) {
                return NextResponse.json({ error: "Old password is required", code: "missing_old_password" }, { status: 400 });
            }
            if (!current.password) {
                return NextResponse.json({ code: "invalid_old_password", message: "Old password is incorrect." }, { status: 401 });
            }
            const isValid = await bcrypt.compare(oldPassword, current.password);
            if (!isValid) {
                return NextResponse.json({ code: "invalid_old_password", message: "Old password is incorrect." }, { status: 401 });
            }
        }

        // Hash new password and update appropriate model
        const hashed = await bcrypt.hash(isChangingOthers ? "password" : newPassword!, 12);

        // Build update payload and select fields to return
        const updateData: any = { password: hashed };
        const selectFields: any = { id: true, updatedAt: true };

        // Update and return friendly result
        const updated = await (modelInfo.model as any).update({
            where: { id: userId },
            data: updateData,
            select: selectFields,
        });

        return successResponse({ message: "Password changed successfully", data: updated });
    } catch (error) {
        return handleError(error, "Failed to change password");
    }
}
