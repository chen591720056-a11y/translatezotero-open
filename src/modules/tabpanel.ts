import { getLocaleID } from "../utils/locale";
import { config } from "../../package.json";
import { getPref, setPref } from "../utils/prefs";
import { getLastTranslateTask } from "../utils/task";
import { TranslatorPanel } from "../elements/panel";
import { isWindowAlive } from "../utils/window";
import { services } from "./services";
import {
  exportChineseWordMarkdownHtmlForItem,
  generateChineseWordForItems,
  getChineseWordItemSummary,
  openChineseWordPrivacyAuditForItem,
  openChineseWordVersionCompareForItem,
  openLatestChineseWordForItem,
  openLatestChineseWordQAReportForItem,
  rerunChineseWordFigureOcrForItem,
} from "./cnword/mineruWord";
import {
  applyCNWordAutoTagsForItems,
  configureCNWordWorkspaceMapping,
  getCNWordStudioItemStatus,
  openCNWordPrivacyAuditForItems,
  openCNWordReproductionPlanForItems,
  openCNWordReviewMatrixForItems,
  openCNWordWorkspaceForItem,
  runCNWordCollectionBatch,
} from "./cnword/studio";

let paneKey = "";
let cnWordPaneKey = "";

export function registerReaderTabPanel() {
  const key = Zotero.ItemPaneManager.registerSection({
    paneID: "translate",
    pluginID: config.addonID,
    header: {
      l10nID: getLocaleID("itemPaneSection-header"),
      icon: `chrome://${config.addonRef}/content/icons/section-16.svg`,
    },
    sidenav: {
      l10nID: getLocaleID("itemPaneSection-sidenav"),
      icon: `chrome://${config.addonRef}/content/icons/section-20.svg`,
      // @ts-ignore
      orderable: false,
    },
    bodyXHTML: "<translator-plugin-panel />",
    onInit,
    onDestroy,
    onRender: ({ body, item }) => {
      const panel = body.querySelector(
        "translator-plugin-panel",
      ) as TranslatorPanel;
      panel.item = item;
      panel.render();
      onUpdateHeight({ body });
    },
    onItemChange,
    sectionButtons: [
      {
        type: "openStandalone",
        icon: "chrome://zotero/skin/16/universal/open-link.svg",
        l10nID: getLocaleID("itemPaneSection-openStandalone"),
        onClick: ({ event }) => {
          openWindowPanel();
        },
      },
      {
        type: "fullHeight",
        icon: `chrome://${config.addonRef}/content/icons/full-16.svg`,
        l10nID: getLocaleID("itemPaneSection-fullHeight"),
        onClick: ({ body }) => {
          const details = body.closest("item-details");
          onUpdateHeight({ body });
          // @ts-ignore 'item-details' is a custom element on Zotero
          details.scrollToPane(paneKey);
        },
      },
    ],
  });
  if (key) paneKey = key;

  const cnWordKey = Zotero.ItemPaneManager.registerSection({
    paneID: "cnword",
    pluginID: config.addonID,
    header: {
      l10nID: getLocaleID("cnword-itemPaneSection-header"),
      icon: `chrome://${config.addonRef}/content/icons/section-16.svg`,
    },
    sidenav: {
      l10nID: getLocaleID("cnword-itemPaneSection-sidenav"),
      icon: `chrome://${config.addonRef}/content/icons/section-20.svg`,
      // @ts-ignore
      orderable: false,
    },
    bodyXHTML: `<html:div class="cnword-panel"></html:div>`,
    onInit,
    onDestroy,
    onRender: ({ body, item }) => {
      void renderCNWordPanel(body, item);
      onUpdateHeight({ body });
    },
    onItemChange,
    sectionButtons: [
      {
        type: "refresh",
        icon: "chrome://zotero/skin/16/universal/refresh.svg",
        l10nID: getLocaleID("cnword-itemPaneSection-regenerate"),
        onClick: ({ item }) => {
          if (item) {
            void generateChineseWordForItems([item], true);
          }
        },
      },
    ],
  });
  if (cnWordKey) cnWordPaneKey = cnWordKey;
}

async function openWindowPanel() {
  if (addon.data.panel.windowPanel && !addon.data.panel.windowPanel.closed) {
    addon.data.panel.windowPanel.close();
  }
  const dialogData = {
    loadLock: Zotero.Promise.defer(),
  };
  const win: Window = ztoolkit.getGlobal("openDialog")(
    `chrome://${config.addonRef}/content/standalone.xhtml`,
    `${config.addonRef}-standalone`,
    `chrome,extrachrome,menubar,resizable=yes,scrollbars,status,dialog=no,${
      getPref("keepWindowTop") ? ",alwaysRaised=yes" : ""
    }`,
    dialogData,
  )!;
  await dialogData.loadLock.promise;
  buildExtraPanel(win.document);
  updateExtraPanel(win.document);
  addon.data.panel.windowPanel = win;
}

export function updateReaderTabPanels() {
  Object.values(addon.data.panel.activePanels).forEach((refresh: any) =>
    refresh(),
  );
  const win = addon.data.panel.windowPanel;
  if (win && isWindowAlive(win)) {
    updateExtraPanel(win.document);
  }
}

function onInit({ body, refresh }: { body: HTMLElement; refresh: () => void }) {
  const paneUID = Zotero.Utilities.randomString(8);
  body.dataset.paneUid = paneUID;
  addon.data.panel.activePanels[paneUID] = refresh;
}

function buildExtraPanel(doc: Document) {
  doc.querySelector("#add-source")?.addEventListener("click", () => {
    const extraServices = getPref("extraEngines");
    const allServices = services.getAllServices();
    setPref(
      "extraEngines",
      extraServices
        ? `${extraServices},${allServices[0].id}`
        : allServices[0].id,
    );
    openWindowPanel();
  });
  const pinButton = doc.querySelector("#pin-window") as XUL.Button;
  pinButton?.addEventListener("click", () => {
    setPref("keepWindowTop", !getPref("keepWindowTop"));
    openWindowPanel();
  });
  pinButton.dataset.l10nArgs = JSON.stringify({
    mode: getPref("keepWindowTop") ? "pinned" : "unpinned",
  });

  const extraEngines = (getPref("extraEngines") as string)
    .split(",")
    .filter((thisServiceId) => services.getServiceById(thisServiceId));
  if (!extraEngines.length) {
    return;
  }
  ztoolkit.UI.appendElement(
    {
      tag: "vbox",
      styles: {
        flexShrink: "1",
        flexGrow: "1",
      },
      children: extraEngines.map((serviceId, idx) => {
        return {
          tag: "vbox",
          styles: {
            flexShrink: "1",
            flexGrow: "1",
          },
          children: [
            {
              tag: "hbox",
              id: `${serviceId}-${idx}`,
              attributes: {
                align: "center",
              },
              classList: [serviceId],
              children: [
                {
                  tag: "menulist",
                  attributes: {
                    value: serviceId,
                    native: "true",
                  },
                  listeners: [
                    {
                      type: "command",
                      listener: (ev: Event) => {
                        const menulist = ev.currentTarget as XUL.MenuList;
                        const newService = menulist.value;
                        const [serviceId, idx] =
                          menulist.parentElement?.id.split("-") || [];
                        const extraServices = (
                          getPref("extraEngines") as string
                        ).split(",");
                        if (extraServices[Number(idx)] === serviceId) {
                          // If the idx and service matches
                          extraServices[Number(idx)] = newService;
                          menulist.parentElement!.id = `${newService}-${idx}`;
                          menulist.parentElement!.className = newService;
                          setPref("extraEngines", extraServices.join(","));
                        } else {
                          // Otherwise reload window
                          openWindowPanel();
                        }
                      },
                    },
                  ],
                  children: [
                    {
                      tag: "menupopup",
                      children: services
                        .getAllServicesWithType("sentence")
                        .map((s) => ({
                          tag: "menuitem",
                          attributes: {
                            label: services.getServiceNameByID(s.id),
                            value: s.id,
                          },
                        })),
                    },
                  ],
                },
                {
                  tag: "button",
                  namespace: "xul",
                  attributes: {
                    "data-l10n-id": getLocaleID("remove-source"),
                  },
                  listeners: [
                    {
                      type: "click",
                      listener: (ev) => {
                        const [serviceId, idx] =
                          (ev.target as XUL.Button).parentElement?.id.split(
                            "-",
                          ) || [];
                        const extraServices = (
                          getPref("extraEngines") as string
                        ).split(",");
                        // If the idx and service matches
                        if (extraServices[Number(idx)] === serviceId) {
                          extraServices.splice(Number(idx), 1);
                          setPref("extraEngines", extraServices.join(","));
                        }
                        openWindowPanel();
                      },
                    },
                  ],
                },
              ],
            },
            {
              tag: "editable-text",
              namespace: "xul",
              attributes: {
                multiline: "true",
              },
              styles: {
                fontSize: `${getPref("fontSize")}px`,
                lineHeight: getPref("lineHeight") as string,
              },
            },
          ],
        };
      }),
    },
    doc.querySelector("#extra-container")!,
  );
}

function onItemChange({
  tabType,
  item,
  body,
  setEnabled,
}: {
  tabType: string;
  item: Zotero.Item;
  body: HTMLElement;
  setEnabled: (enabled: boolean) => void;
}) {
  if (tabType !== "reader") {
    setEnabled(false);
  }
  body.dataset.itemID = String(item?.id);
  return true;
}

function updateExtraPanel(container: HTMLElement | Document) {
  const lastTask = getLastTranslateTask();
  const panel = container.querySelector(
    "translator-plugin-panel",
  ) as TranslatorPanel;
  if (panel) {
    panel.item = Zotero.Items.get(lastTask?.itemId || -1);
    panel.render();
  }

  const extraTasks = lastTask?.extraTasks;
  if (extraTasks?.length === 0) {
    return;
  }
  extraTasks?.forEach((task) => {
    Array.from(
      container.querySelectorAll(`.${task.service}+editable-text`),
    ).forEach((elem) => ((elem as HTMLTextAreaElement).value = task.result));
  });
}

function onDestroy(options: any) {
  const { body } = options;
  const paneUID = body.dataset.paneUid;
  delete addon.data.panel.activePanels[paneUID];
}

async function renderCNWordPanel(body: HTMLElement, item: Zotero.Item) {
  const doc = body.ownerDocument;
  const panel = body.querySelector(".cnword-panel") as HTMLElement;
  if (!panel) {
    return;
  }
  panel.textContent = "Loading Chinese Word status...";
  panel.classList.add("cnword-panel");
  try {
    const [summary, studioStatus] = await Promise.all([
      getChineseWordItemSummary(item),
      getCNWordStudioItemStatus(item),
    ]);
    panel.textContent = "";
    const rows = [
      ["Status", formatStatus(summary.status)],
      ["Report", formatStatus(studioStatus.reportStatus)],
      ["Index", studioStatus.indexStatus === "ready" ? "Ready" : "Not indexed"],
      ["Repro score", `${studioStatus.reproducibilityScore}/100`],
      ["Auto tags", studioStatus.autoTagLabels.join(", ") || "None"],
      ["Workspace", studioStatus.workspaceLabel],
      ["QA", `${summary.qa.critical} critical / ${summary.qa.warnings} warnings / ${summary.qa.notes} notes`],
      ["History", `${summary.historyCount} version${summary.historyCount === 1 ? "" : "s"}`],
      ["Cache hits", `${summary.cacheHitCount}${summary.lastCacheHitAt ? `, last ${formatDate(summary.lastCacheHitAt)}` : ""}`],
      ["Updated", summary.updatedAt ? formatDate(summary.updatedAt) : "Never"],
      ["Word", summary.outputPath || "No output yet"],
    ];
    rows.forEach(([label, value]) => {
      const row = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      row.className = "cnword-row";
      const labelElem = doc.createElementNS("http://www.w3.org/1999/xhtml", "span");
      labelElem.className = "cnword-label";
      labelElem.textContent = label;
      const valueElem = doc.createElementNS("http://www.w3.org/1999/xhtml", "span");
      valueElem.className = "cnword-value";
      valueElem.textContent = value;
      row.append(labelElem, valueElem);
      panel.appendChild(row);
    });
    if (summary.stats) {
      const stats = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      stats.className = "cnword-stats";
      stats.textContent = `Translated ${summary.stats.blocksTranslated}/${summary.stats.blocksTotal} blocks; dropped figure OCR ${summary.stats.figOcrBlocksDropped}; kept tables ${summary.stats.tablesKept}.`;
      panel.appendChild(stats);
    }
    panel.appendChild(
      makeCNWordButtons(doc, item, Boolean(summary.outputPath), summary.historyCount),
    );
  } catch (error) {
    panel.textContent = error instanceof Error ? error.message : String(error);
  }
}

function makeCNWordButtons(
  doc: Document,
  item: Zotero.Item,
  hasOutput: boolean,
  historyCount: number,
): HTMLElement {
  const container = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
  container.className = "cnword-actions";
  const actions: Array<[string, () => void, boolean]> = [
    ["Regenerate", () => void generateChineseWordForItems([item], true), true],
    ["Open Word", () => void openLatestChineseWordForItem(item), hasOutput],
    ["Open QA", () => void openLatestChineseWordQAReportForItem(item), hasOutput],
    ["Figure OCR", () => void rerunChineseWordFigureOcrForItem(item), true],
    ["Compare", () => void openChineseWordVersionCompareForItem(item), historyCount >= 2],
    ["Privacy", () => void openChineseWordPrivacyAuditForItem(item), hasOutput],
    ["Export", () => void exportChineseWordMarkdownHtmlForItem(item), hasOutput],
    ["Auto Tags", () => void applyCNWordAutoTagsForItems([item]), true],
    ["Batch", () => void runCNWordCollectionBatch([item], ["word", "report", "note", "index"]), true],
    ["Matrix", () => void openCNWordReviewMatrixForItems([item]), true],
    ["Repro Plan", () => void openCNWordReproductionPlanForItems([item]), true],
    ["Audit+", () => void openCNWordPrivacyAuditForItems([item]), true],
    ["Workspace", () => void openCNWordWorkspaceForItem(item), true],
    ["Map", () => void configureCNWordWorkspaceMapping(item), true],
  ];
  for (const [label, command, enabled] of actions) {
    const button = doc.createXULElement("button");
    button.setAttribute("label", label);
    (button as XUL.Button).disabled = !enabled;
    button.addEventListener("command", command);
    container.appendChild(button);
  }
  return container;
}

function formatStatus(status: string): string {
  const labels: Record<string, string> = {
    missing: "No Word generated",
    ready: "Ready",
    blocked: "Blocked by QA",
    stale: "Output missing",
  };
  return labels[status] || status;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value;
}

function onUpdateHeight({ body }: { body: HTMLElement }) {
  const details = body.closest("item-details");
  const head = body.closest("item-pane-custom-section")?.querySelector(".head");
  const heightKey = "--details-height";

  body?.style.setProperty(
    heightKey,
    `${details!.querySelector(".zotero-view-item")!.clientHeight - head!.clientHeight - 8}px`,
  );
}
