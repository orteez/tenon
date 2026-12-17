import type { ModuleManifest, RolePermission } from "@tenon/manifest-sdk";
import { RbacError } from "./errors.js";

export interface Actor {
  id: string;
  name?: string;
  roles: string[];
}

export function hasAnyRole(actor: Actor, allowedRoles: readonly string[]): boolean {
  if (actor.roles.length === 0 || allowedRoles.length === 0) {
    return false;
  }
  return actor.roles.some((role) => allowedRoles.includes(role));
}

export function assertActorHasRole(
  actor: Actor,
  allowedRoles: readonly string[],
  context: { action: string; moduleId: string; transitionId?: string },
): void {
  if (!hasAnyRole(actor, allowedRoles)) {
    throw new RbacError(
      `Actor "${actor.id}" with roles [${actor.roles.join(", ")}] is not authorized for ${context.action}. Required one of: [${allowedRoles.join(", ")}]`,
      {
        actorId: actor.id,
        actorRoles: actor.roles,
        allowedRoles: [...allowedRoles],
        ...context,
      },
    );
  }
}

export function getAllowedRolesForPermission(
  manifest: ModuleManifest,
  permission: RolePermission,
): string[] {
  return manifest.roles.filter((r) => r.permissions.includes(permission)).map((r) => r.id);
}

export function assertActorHasPermission(
  manifest: ModuleManifest,
  actor: Actor,
  permission: RolePermission,
): void {
  const allowedRoles = getAllowedRolesForPermission(manifest, permission);
  assertActorHasRole(actor, allowedRoles, {
    action: `${manifest.id}:${permission}`,
    moduleId: manifest.id,
  });
}
