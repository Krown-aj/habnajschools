export async function resetUserPassword(userId: string, role: "admin" | "super" | "teacher" | "student" | "parent") {
    const confirmed = window.confirm("Reset this account password to the default password 'password'?");
    if (!confirmed) return;

    const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, role, resetToDefault: true }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not reset password.");
}
