import { confirmDialog } from "primereact/confirmdialog";

export async function resetUserPassword(userId: string, role: "admin" | "super" | "teacher" | "student" | "parent") {
    const confirmed = await new Promise<boolean>((resolve) => {
        confirmDialog({
            header: "Confirm password reset",
            message: "Reset this account password to the default password 'password'?",
            icon: "pi pi-key",
            acceptLabel: "Reset password",
            rejectLabel: "Cancel",
            acceptClassName: "p-button-danger",
            rejectClassName: "p-button-text",
            accept: () => resolve(true),
            reject: () => resolve(false),
            onHide: () => resolve(false),
        });
    });
    if (!confirmed) return false;

    const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, role, resetToDefault: true }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not reset password.");
    return true;
}
