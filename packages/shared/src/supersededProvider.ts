import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

/** The provider new threads use instead of this one. Threads already bound to it keep it. */
export function providerReplacement(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId,
): ServerProvider | undefined {
  const driver = providers.find((provider) => provider.instanceId === instanceId)?.newThreadsUse;
  if (driver === undefined) return undefined;
  return providers.find(
    (provider) =>
      provider.driver === driver &&
      provider.enabled &&
      provider.installed &&
      provider.availability !== "unavailable" &&
      provider.auth.status !== "unauthenticated" &&
      provider.models.length > 0,
  );
}

export function redirectSupersededSelection<S extends ModelSelection | null | undefined>(
  providers: ReadonlyArray<ServerProvider>,
  selection: S,
): S | ModelSelection {
  if (!selection) return selection;
  const target = providerReplacement(providers, selection.instanceId);
  const model =
    target?.models.find((candidate) => candidate.slug === selection.model) ??
    target?.models.find((candidate) => candidate.isDefault) ??
    target?.models[0];
  return target && model ? { instanceId: target.instanceId, model: model.slug } : selection;
}
