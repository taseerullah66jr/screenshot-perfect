import { describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/role-guard";

describe("server role guard", () => {
  it("allows an operation only when the authenticated role check succeeds", async () => {
    const checkRole = vi.fn().mockResolvedValue(true);

    await expect(requireRole("admin", checkRole)).resolves.toBeUndefined();
    expect(checkRole).toHaveBeenCalledOnce();
  });

  it("rejects missing roles and propagates role lookup errors", async () => {
    await expect(requireRole("student", async () => false)).rejects.toThrow(
      "Student access is required.",
    );
    await expect(
      requireRole("admin", async () => {
        throw new Error("Role lookup failed.");
      }),
    ).rejects.toThrow("Role lookup failed.");
  });
});
