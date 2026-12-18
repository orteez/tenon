import type { ModuleManifest } from "@tenon/manifest-sdk";

export interface ModuleCatalogSurfaceSummary {
  web: true;
  desktop: boolean;
  mobile: boolean;
  enabled: Array<"web" | "desktop" | "mobile">;
  webPrimitives: string[];
  offlineQueueableTransitions: string[];
  captureModes: string[];
  hardwareBridges: string[];
}

export interface ModuleCatalogEntry {
  id: string;
  name: string;
  entityName: string;
  tableName: string;
  version: string;
  description: string;
  states: string[];
  stateCount: number;
  transitionCount: number;
  ledgerPostingTransitionCount: number;
  ledgerHookCount: number;
  accountCodes: string[];
  fieldCount: number;
  relationCount: number;
  roleIds: string[];
  surfaces: ModuleCatalogSurfaceSummary;
}

export interface ModuleCatalogSummary {
  moduleCount: number;
  totalFields: number;
  totalTransitions: number;
  totalLedgerPostingTransitions: number;
  uniqueAccountCodes: string[];
  modules: ModuleCatalogEntry[];
}

/**
 * Builds deterministic, structured catalog metadata from a list of Tenon
 * `ModuleManifest` definitions for schema export and documentation tooling.
 */
export function buildModuleCatalogSummary(
  manifests: readonly ModuleManifest[],
): ModuleCatalogSummary {
  const uniqueAccounts = new Set<string>();
  let totalFields = 0;
  let totalTransitions = 0;
  let totalLedgerPostingTransitions = 0;

  const modules: ModuleCatalogEntry[] = manifests.map((manifest) => {
    const ledgerPostingTransitionCount = manifest.transitions.filter(
      (transition) => transition.ledgerHooks.length > 0,
    ).length;
    const ledgerHookCount = manifest.transitions.reduce(
      (sum, transition) => sum + transition.ledgerHooks.length,
      0,
    );

    const accountCodesSet = new Set<string>();
    for (const account of manifest.chartOfAccounts) {
      accountCodesSet.add(account.code);
      uniqueAccounts.add(account.code);
    }
    for (const transition of manifest.transitions) {
      for (const hook of transition.ledgerHooks) {
        for (const entry of hook.entries) {
          accountCodesSet.add(entry.accountCode);
          uniqueAccounts.add(entry.accountCode);
        }
      }
    }

    const enabledSurfaces: Array<"web" | "desktop" | "mobile"> = ["web"];
    const hasDesktop = manifest.surfaces.desktop !== undefined;
    const hasMobile = manifest.surfaces.mobile !== undefined;
    if (hasDesktop) {
      enabledSurfaces.push("desktop");
    }
    if (hasMobile) {
      enabledSurfaces.push("mobile");
    }

    totalFields += manifest.fields.length;
    totalTransitions += manifest.transitions.length;
    totalLedgerPostingTransitions += ledgerPostingTransitionCount;

    return {
      id: manifest.id,
      name: manifest.name,
      entityName: manifest.entityName,
      tableName: manifest.tableName,
      version: manifest.version,
      description: manifest.description,
      states: manifest.states.map((state) => state.id),
      stateCount: manifest.states.length,
      transitionCount: manifest.transitions.length,
      ledgerPostingTransitionCount,
      ledgerHookCount,
      accountCodes: [...accountCodesSet].sort(),
      fieldCount: manifest.fields.length,
      relationCount: manifest.relations.length,
      roleIds: manifest.roles.map((role) => role.id),
      surfaces: {
        web: true,
        desktop: hasDesktop,
        mobile: hasMobile,
        enabled: enabledSurfaces,
        webPrimitives: [...manifest.surfaces.web.primitives],
        offlineQueueableTransitions: [
          ...(manifest.surfaces.mobile?.offlineQueueableTransitions ?? []),
        ],
        captureModes: [...(manifest.surfaces.mobile?.captureModes ?? [])],
        hardwareBridges: [...(manifest.surfaces.desktop?.hardwareBridges ?? [])],
      },
    };
  });

  return {
    moduleCount: modules.length,
    totalFields,
    totalTransitions,
    totalLedgerPostingTransitions,
    uniqueAccountCodes: [...uniqueAccounts].sort(),
    modules,
  };
}
