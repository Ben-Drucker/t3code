import { listUsageAccounts } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { UsersIcon } from "lucide-react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";

/** Picks which accounts' limits the usage page and thread details show. */
export function UsageAccountsMenu({
  presentations,
}: {
  readonly presentations: Parameters<typeof listUsageAccounts>[0];
}) {
  const gt = useGT();
  const hidden = useClientSettings((settings) => settings.usageHiddenAccounts);
  const accounts = listUsageAccounts(presentations);
  if (accounts.length === 0) return null;
  return (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant="ghost" className="self-end" />}>
        <UsersIcon aria-hidden="true" className="size-3.5" />
        {gt({ context: "button, picks which accounts' usage is shown" })`Accounts`}
      </MenuTrigger>
      <MenuPopup align="end">
        {accounts.map(({ id, driver, family, detail }) => {
          const name =
            family === "glm"
              ? "GLM"
              : family === "kimi"
                ? "Kimi"
                : driver
                  ? (providerClients.get(driver)?.label ?? driver)
                  : null;
          return (
            <MenuCheckboxItem
              key={id}
              checked={!hidden.includes(id)}
              onCheckedChange={(checked) =>
                updateClientSettings({
                  usageHiddenAccounts: checked
                    ? hidden.filter((entry) => entry !== id)
                    : [...hidden, id],
                })
              }
            >
              {[name, detail === name ? null : detail].filter(Boolean).join(" · ")}
            </MenuCheckboxItem>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}
