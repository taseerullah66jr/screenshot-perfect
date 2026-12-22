export async function requireRole(
  role: "admin" | "student",
  checkRole: () => Promise<boolean>,
): Promise<void> {
  const allowed = await checkRole();
  if (!allowed) {
    throw new Error(`${role === "admin" ? "Administrator" : "Student"} access is required.`);
  }
}
