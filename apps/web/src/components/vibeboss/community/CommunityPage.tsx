import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon, PackageCheckIcon, PlusIcon, FilePlus2Icon, PuzzleIcon } from "lucide-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { isElectron } from "../../../env";
import { usePrimaryEnvironmentId } from "../../../state/environments";
import { SingleEnvironmentMenu } from "../../settings/SettingsScopeSentence";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { SidebarInset } from "../../ui/sidebar";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { Empty, SkillCatalog } from "./Catalog";
import { SkillAction, SkillDialog, SkillUpdates, Warning } from "./SkillDialog";
import type { Rank } from "./community";
import { useCommunity } from "./useCommunity";
import { useCommunityPlugins } from "./useCommunityPlugins";
import { PluginCatalog } from "./PluginCatalog";
import { InstalledPluginDetails, PluginDialog, PluginConfirmation } from "./PluginDialog";
import { ServiceConfirmation, ServiceDialog } from "./ServiceDialog";
import { FeedbackContext, useFeedback } from "./feedback";
import css from "./Community.module.css";

export function CommunityPage() {
  const primary = usePrimaryEnvironmentId();
  const target = useSearch({ from: "/_chat/community", select: (s) => s.environmentId });
  const environmentId = target ?? primary;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      {environmentId ? <Community key={environmentId} environmentId={environmentId} /> : null}
    </SidebarInset>
  );
}

function Community({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const feedback = useFeedback(environmentId);
  const store = useCommunity(environmentId);
  const { data, api, page, setPage } = store;
  const plugins = useCommunityPlugins(environmentId, store);
  const search = useSearch({ from: "/_chat/community" });
  const pluginTab = plugins.supported && search.tab === "plugins";
  const selectedPlugin =
    pluginTab && search.plugin ? plugins.items.find((p) => p.id === search.plugin) : undefined;
  const localPlugin =
    pluginTab && search.plugin && !plugins.loading && !selectedPlugin
      ? plugins.installed(search.plugin)
      : undefined;
  const localService =
    pluginTab && search.plugin ? plugins.services.installed(search.plugin)?.plugin : undefined;
  const selectedService =
    pluginTab && search.plugin
      ? (plugins.serviceItems.find((p) => p.id === search.plugin) ?? localService)
      : undefined;
  const pluginCount = plugins.items.length + plugins.serviceItems.length;
  const tabs = (
    <div className={css.segment} role="group" aria-label={gt`Community categories`}>
      <button
        type="button"
        aria-pressed={!pluginTab}
        onClick={() =>
          void navigate({ to: "/community", search: { environmentId }, replace: true })
        }
      >
        {gt`Skills`}
        {data ? <small>{data.index.skills.length}</small> : null}
      </button>
      {plugins.supported && (pluginCount || pluginTab) ? (
        <button type="button" aria-pressed={pluginTab} onClick={() => plugins.show()}>
          <PuzzleIcon size={14} />
          {gt`Plugins`}
          {pluginCount ? <small>{pluginCount}</small> : null}
        </button>
      ) : null}
    </div>
  );
  const [rank, setRank] = useState<Rank | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const homePosition = useRef(0);
  const showRank = (value: Rank | null) => {
    if (!scroll.current) return;
    if (value) homePosition.current = scroll.current.scrollTop;
    flushSync(() => setRank(value));
    scroll.current.scrollTop = value ? 0 : homePosition.current;
  };
  const updates = data?.index.skills.filter((skill) => store.state(skill).outdated.length) ?? [];
  const selected = page && "id" in page ? data?.index.skills.find((s) => s.id === page.id) : null;
  const installed = () =>
    void navigate({
      to: "/settings/capabilities",
      search: { environmentId, tab: pluginTab ? "plugins" : "skills" },
    });
  const retry = (
    <Button size="sm" disabled={store.loading} onClick={store.retry}>
      {store.loading ? gt`Connecting…` : gt`Retry connection`}
    </Button>
  );
  const status = store.offline
    ? gt`Unable to connect to the community right now.`
    : gt`Could not load the skill list.`;
  const header = (
    <>
      {store.offline || store.failure ? (
        <div className={css.message}>
          <Warning>{status}</Warning>
          {retry}
        </div>
      ) : null}
      {!api.agents.length ? (
        <div className={css.message}>
          <Warning>{gt`Enable an agent first.`}</Warning>
          <button
            type="button"
            className={css.jump}
            onClick={() => void navigate({ to: "/settings/providers" })}
          >{gt`Add agent`}</button>
        </div>
      ) : null}
      {!api.canWrite ? <Warning>{gt`This connection cannot change settings.`}</Warning> : null}
    </>
  );
  return (
    <FeedbackContext value={feedback}>
      <div className={css.page}>
        <WorkspacePageHeader electron={isElectron} className="border-b">
          {rank ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Back to community home`}
              onClick={() => showRank(null)}
            >
              <ArrowLeftIcon />
            </Button>
          ) : null}
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
            {rank === "week"
              ? gt`Trending downloads`
              : rank === "total"
                ? gt`Most downloads`
                : gt`Developer community`}
          </h1>
          {!rank ? (
            <div className={css.headerActions}>
              <Button size="sm" variant="outline" onClick={installed}>
                <PackageCheckIcon />
                {gt`Installed`}
              </Button>
              <Menu>
                <MenuTrigger render={<Button size="sm" variant="outline" />}>
                  <PlusIcon />
                  {gt`Create`}
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => void api.openDraft(gt`Help me create a skill: `)}>
                    <FilePlus2Icon />
                    {gt`Create skill`}
                  </MenuItem>
                  {api.plugins && api.guides.includes("vibeboss-create-plugin") ? (
                    <MenuItem onClick={() => void api.openDraft(gt`Help me create a plugin: `)}>
                      <PuzzleIcon />
                      {gt`Create plugin`}
                    </MenuItem>
                  ) : null}
                </MenuPopup>
              </Menu>
            </div>
          ) : null}
        </WorkspacePageHeader>
        <div
          key={pluginTab ? "plugins" : "skills"}
          className={css.scroll}
          data-community-scroll=""
          ref={scroll}
        >
          <div className={css.inner}>
            <div className="flex min-w-0 empty:hidden">
              <SingleEnvironmentMenu
                environmentId={environmentId}
                onChange={(next) =>
                  void navigate({
                    to: "/community",
                    search: { environmentId: next, ...(search.tab ? { tab: search.tab } : {}) },
                  })
                }
              />
            </div>
            {!pluginTab && !data?.index.skills.length && pluginCount ? tabs : null}
            {pluginTab ? (
              <PluginCatalog store={plugins} rank={rank} onRank={showRank}>
                {tabs}
              </PluginCatalog>
            ) : api.supported === false ? (
              <Empty title={gt`Update VibeBoss on this machine to use the community.`} />
            ) : api.supported && !api.canRead ? (
              <Empty title={gt`This connection cannot view the community.`} />
            ) : data?.index.skills.length ? (
              <SkillCatalog
                data={data}
                text={store.text}
                renderAction={(skill) => <SkillAction store={store} skill={skill} />}
                open={(skill) => setPage({ mode: "detail", id: skill.id })}
                updates={updates.length}
                showUpdates={() => setPage({ mode: "updates" })}
                rank={rank}
                onRank={showRank}
                header={header}
              >
                {tabs}
              </SkillCatalog>
            ) : store.failure || data?.offline ? (
              <Empty title={status} body={gt`Installed skills and plugins are still available.`}>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={installed}
                >{gt`View installed`}</Button>
                {retry}
              </Empty>
            ) : data ? (
              <Empty title={gt`No skills available`}>{retry}</Empty>
            ) : (
              <p role="status">{gt`Loading…`}</p>
            )}
          </div>
        </div>
        {pluginTab ? (
          plugins.preview || plugins.removing ? (
            <PluginConfirmation store={plugins} />
          ) : plugins.services.preview || plugins.services.removing || plugins.services.leaving ? (
            <ServiceConfirmation store={plugins.services} />
          ) : selectedService ? (
            <ServiceDialog
              key={selectedService.id}
              plugin={selectedService}
              store={plugins.services}
              environmentId={environmentId}
              offline={plugins.offline}
            />
          ) : selectedPlugin ? (
            <PluginDialog key={selectedPlugin.id} plugin={selectedPlugin} store={plugins} />
          ) : localPlugin ? (
            <InstalledPluginDetails entry={localPlugin} close={() => plugins.show()} />
          ) : null
        ) : page?.mode === "updates" ? (
          <SkillUpdates store={store} items={updates} />
        ) : selected ? (
          <SkillDialog key={selected.id} skill={selected} store={store} />
        ) : null}
      </div>
    </FeedbackContext>
  );
}
