import { config } from "../../package.json";
import { getPref } from "../utils/prefs";
import {
  addTranslateAbstractTask,
  addTranslateTitleTask,
  TranslateTask,
} from "../utils/task";
import {
  copyLatestChineseWordPathForItem,
  configureChineseWordProjectGlossary,
  exportChineseWordMarkdownHtmlForItem,
  generateChineseWordForItems,
  openChineseWordExportDirectory,
  openChineseWordHistoryRecords,
  openChineseWordPrivacyAuditForItem,
  openChineseWordVersionCompareForItem,
  openLatestChineseWordQAReportForItem,
  rerunChineseWordFigureOcrForItem,
  promptUrlAndGenerateChineseWord,
} from "./cnword/mineruWord";
import {
  applyCNWordAutoTagsForItems,
  configureCNWordWorkspaceMapping,
  openCNWordBatchQueue,
  openCNWordPrivacyAuditForItems,
  openCNWordReproductionPlanForItems,
  openCNWordReviewMatrixForItems,
  openCNWordWorkspaceForItem,
  runCNWordCollectionBatch,
  type CNWordBatchTaskKind,
} from "./cnword/studio";

export function registerMenu() {
  const menuIcon = `chrome://${config.addonRef}/content/icons/favicon.png`;

  Zotero.MenuManager.registerMenu({
    menuID: `${config.addonRef}-translate-title`,
    pluginID: config.addonID,
    target: "main/library/item",
    menus: [
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-translateTitle`,
        icon: menuIcon,
        onCommand: (event, context) => {
          if (!context.items?.length) {
            return;
          }
          addon.hooks.onTranslateInBatch(
            context.items
              .map((item) => addTranslateTitleTask(item.id, true))
              .filter((task) => task) as TranslateTask[],
            { noDisplay: true, noCache: true },
          );
        },
        onShowing: (event, context) => {
          context.setVisible(
            !!(
              getPref("showItemMenuTitleTranslation") &&
              context.items?.every((item) => item.isRegularItem())
            ),
          );
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-translateAbstract`,
        icon: menuIcon,
        onCommand: (event, context) => {
          if (!context.items?.length) {
            return;
          }
          addon.hooks.onTranslateInBatch(
            context.items
              .map((item) => addTranslateAbstractTask(item.id, true))
              .filter((task) => task) as TranslateTask[],
            { noDisplay: true, noCache: true },
          );
        },
        onShowing: (event, context) => {
          context.setVisible(
            !!(
              getPref("showItemMenuAbstractTranslation") &&
              context.items?.every((item) => item.isRegularItem())
            ),
          );
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-mineruWord`,
        icon: menuIcon,
        onCommand: (event, context) => {
          if (isOpenExportDirectoryEvent(event)) {
            void openChineseWordExportDirectory();
            return;
          }
          if (!context.items?.length) {
            return;
          }
          void generateChineseWordForItems(
            context.items,
            Boolean((event as MouseEvent).shiftKey),
          );
        },
        onShowing: (event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-mineruWordResumeFailed`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          if (!context.items?.length) {
            return;
          }
          void generateChineseWordForItems(context.items, false);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-mineruWordForceRebuild`,
        icon: menuIcon,
        onCommand: (event, context) => {
          if (!context.items?.length) {
            return;
          }
          void generateChineseWordForItems(context.items, true);
        },
        onShowing: (event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-mineruWordOpenQA`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          const item = context.items?.[0];
          if (!item) {
            return;
          }
          void openLatestChineseWordQAReportForItem(item);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length === 1));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-mineruWordCopyPath`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          const item = context.items?.[0];
          if (!item) {
            return;
          }
          void copyLatestChineseWordPathForItem(item);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length === 1));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-mineruWordOpenHistory`,
        icon: menuIcon,
        onCommand: () => {
          void openChineseWordHistoryRecords();
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordProjectGlossary`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void configureChineseWordProjectGlossary(context.items?.[0]);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordFigureOcrRerun`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          const item = context.items?.[0];
          if (item) {
            void rerunChineseWordFigureOcrForItem(item);
          }
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length === 1));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordCompareVersions`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          const item = context.items?.[0];
          if (item) {
            void openChineseWordVersionCompareForItem(item);
          }
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length === 1));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordPrivacyAudit`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          const item = context.items?.[0];
          if (item) {
            void openChineseWordPrivacyAuditForItem(item);
          }
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length === 1));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordPrivacyAuditBatch`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void openCNWordPrivacyAuditForItems(context.items || []);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordExportMarkdownHtml`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          const item = context.items?.[0];
          if (item) {
            void exportChineseWordMarkdownHtmlForItem(item);
          }
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length === 1));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordAutoTags`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void applyCNWordAutoTagsForItems(context.items || []);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordBatchAll`,
        icon: menuIcon,
        onCommand: (event, context) => {
          void runCNWordCollectionBatch(context.items || [], allBatchKinds(), {
            force: Boolean((event as MouseEvent).shiftKey),
          });
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordBatchReports`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void runCNWordCollectionBatch(context.items || [], ["report", "note", "index"]);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordReviewMatrix`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void openCNWordReviewMatrixForItems(context.items || []);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordReproductionPlan`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void openCNWordReproductionPlanForItems(context.items || []);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordWorkspaceMap`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void configureCNWordWorkspaceMapping(context.items?.[0]);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordWorkspaceOpen`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void openCNWordWorkspaceForItem(context.items?.[0]);
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-itemmenu-cnwordBatchQueue`,
        icon: menuIcon,
        onCommand: () => {
          void openCNWordBatchQueue();
        },
        onShowing: (_event, context) => {
          context.setVisible(Boolean(context.items?.length));
        },
      },
    ],
  });

  Zotero.MenuManager.registerMenu({
    menuID: `${config.addonRef}-cnword-collection`,
    pluginID: config.addonID,
    target: "main/library/collection",
    menus: [
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-collectionmenu-cnwordBatchAll`,
        icon: menuIcon,
        onCommand: (event, context) => {
          void withCollectionItems(context, (items) =>
            runCNWordCollectionBatch(items, allBatchKinds(), {
              force: Boolean((event as MouseEvent).shiftKey),
            }),
          );
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-collectionmenu-cnwordBatchReports`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void withCollectionItems(context, (items) =>
            runCNWordCollectionBatch(items, ["report", "note", "index"]),
          );
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-collectionmenu-cnwordAutoTags`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void withCollectionItems(context, applyCNWordAutoTagsForItems);
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-collectionmenu-cnwordReviewMatrix`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void withCollectionItems(context, openCNWordReviewMatrixForItems);
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-collectionmenu-cnwordReproductionPlan`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void withCollectionItems(context, openCNWordReproductionPlanForItems);
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-collectionmenu-cnwordPrivacyAudit`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void withCollectionItems(context, openCNWordPrivacyAuditForItems);
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-collectionmenu-cnwordWorkspaceMap`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void withCollectionItems(context, (items) =>
            configureCNWordWorkspaceMapping(items[0]),
          );
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-collectionmenu-cnwordWorkspaceOpen`,
        icon: menuIcon,
        onCommand: (_event, context) => {
          void withCollectionItems(context, (items) =>
            openCNWordWorkspaceForItem(items[0]),
          );
        },
      },
      {
        menuType: "menuitem",
        l10nID: `${config.addonRef}-collectionmenu-cnwordBatchQueue`,
        icon: menuIcon,
        onCommand: () => {
          void openCNWordBatchQueue();
        },
      },
    ],
  });

  registerToolsMenuItem();
}

function registerToolsMenuItem() {
  const doc = Zotero.getMainWindow()?.document;
  const popup =
    doc?.getElementById("menu_ToolsPopup") ||
    doc?.getElementById("menuToolsPopup");
  if (!doc || !popup || doc.getElementById(`${config.addonRef}-tools-mineruWord`)) {
    return;
  }
  const item = doc.createXULElement("menuitem");
  item.id = `${config.addonRef}-tools-mineruWord`;
  item.setAttribute("label", "From URL to Chinese Word (MinerU)");
  item.setAttribute(
    "tooltiptext",
    "Hold Shift while clicking to force regeneration. Hold Alt/Option or Ctrl to open the export directory.",
  );
  item.addEventListener("command", (event) => {
    if (isOpenExportDirectoryEvent(event)) {
      void openChineseWordExportDirectory();
      return;
    }
    void promptUrlAndGenerateChineseWord(Boolean((event as MouseEvent).shiftKey));
  });
  popup.appendChild(item);

  const batchWorkbenchItem = doc.createXULElement("menuitem");
  batchWorkbenchItem.id = `${config.addonRef}-tools-cnword-batch-workbench`;
  batchWorkbenchItem.setAttribute("label", "Chinese Word Batch Workbench");
  batchWorkbenchItem.setAttribute(
    "tooltiptext",
    "Run selected items through the CN Paper Studio Word, report, note, and index queue.",
  );
  batchWorkbenchItem.addEventListener("command", (event) => {
    const items = getSelectedLibraryItems();
    if (!items.length) {
      void promptUrlAndGenerateChineseWord(Boolean((event as MouseEvent).shiftKey));
      return;
    }
    void runCNWordCollectionBatch(items, allBatchKinds(), {
      force: Boolean((event as MouseEvent).shiftKey),
    });
  });
  popup.appendChild(batchWorkbenchItem);

  const queueItem = doc.createXULElement("menuitem");
  queueItem.id = `${config.addonRef}-tools-cnword-open-batch-queue`;
  queueItem.setAttribute("label", "Open CN Paper Studio Batch Queue");
  queueItem.addEventListener("command", () => {
    void openCNWordBatchQueue();
  });
  popup.appendChild(queueItem);

  const resumeFailedItem = doc.createXULElement("menuitem");
  resumeFailedItem.id = `${config.addonRef}-tools-cnword-resume-failed`;
  resumeFailedItem.setAttribute("label", "Resume Chinese Word Queue");
  resumeFailedItem.setAttribute(
    "tooltiptext",
    "Resume selected items without forcing cached successful outputs to rebuild.",
  );
  resumeFailedItem.addEventListener("command", () => {
    const items = getSelectedLibraryItems();
    if (!items.length) {
      void promptUrlAndGenerateChineseWord(false);
      return;
    }
    void generateChineseWordForItems(items, false);
  });
  popup.appendChild(resumeFailedItem);

  const forceRebuildItem = doc.createXULElement("menuitem");
  forceRebuildItem.id = `${config.addonRef}-tools-cnword-force-rebuild`;
  forceRebuildItem.setAttribute("label", "Force Rebuild Chinese Word");
  forceRebuildItem.addEventListener("command", () => {
    const items = getSelectedLibraryItems();
    if (!items.length) {
      void promptUrlAndGenerateChineseWord(true);
      return;
    }
    void generateChineseWordForItems(items, true);
  });
  popup.appendChild(forceRebuildItem);

  const historyItem = doc.createXULElement("menuitem");
  historyItem.id = `${config.addonRef}-tools-open-cnword-history`;
  historyItem.setAttribute("label", "Open Chinese Word History Records");
  historyItem.addEventListener("command", () => {
    void openChineseWordHistoryRecords();
  });
  popup.appendChild(historyItem);

  const openDirectoryItem = doc.createXULElement("menuitem");
  openDirectoryItem.id = `${config.addonRef}-tools-open-cnword-export-directory`;
  openDirectoryItem.setAttribute("label", "Open Chinese Word Export Directory");
  openDirectoryItem.addEventListener("command", () => {
    void openChineseWordExportDirectory();
  });
  popup.appendChild(openDirectoryItem);

  const projectGlossaryItem = doc.createXULElement("menuitem");
  projectGlossaryItem.id = `${config.addonRef}-tools-cnword-project-glossary`;
  projectGlossaryItem.setAttribute("label", "Configure Project Chinese Word Glossary");
  projectGlossaryItem.addEventListener("command", () => {
    void configureChineseWordProjectGlossary(getSelectedLibraryItems()[0]);
  });
  popup.appendChild(projectGlossaryItem);

  const workspaceMapItem = doc.createXULElement("menuitem");
  workspaceMapItem.id = `${config.addonRef}-tools-cnword-workspace-map`;
  workspaceMapItem.setAttribute("label", "Map CN Paper Studio Workspace");
  workspaceMapItem.addEventListener("command", () => {
    void configureCNWordWorkspaceMapping(getSelectedLibraryItems()[0]);
  });
  popup.appendChild(workspaceMapItem);

  const workspaceOpenItem = doc.createXULElement("menuitem");
  workspaceOpenItem.id = `${config.addonRef}-tools-cnword-workspace-open`;
  workspaceOpenItem.setAttribute("label", "Open CN Paper Studio Workspace");
  workspaceOpenItem.addEventListener("command", () => {
    void openCNWordWorkspaceForItem(getSelectedLibraryItems()[0]);
  });
  popup.appendChild(workspaceOpenItem);

  const autoTagsItem = doc.createXULElement("menuitem");
  autoTagsItem.id = `${config.addonRef}-tools-cnword-auto-tags`;
  autoTagsItem.setAttribute("label", "Apply CN Paper Studio Auto Tags");
  autoTagsItem.addEventListener("command", () => {
    void applyCNWordAutoTagsForItems(getSelectedLibraryItems());
  });
  popup.appendChild(autoTagsItem);

  const reviewMatrixItem = doc.createXULElement("menuitem");
  reviewMatrixItem.id = `${config.addonRef}-tools-cnword-review-matrix`;
  reviewMatrixItem.setAttribute("label", "Build Review Matrix");
  reviewMatrixItem.addEventListener("command", () => {
    void openCNWordReviewMatrixForItems(getSelectedLibraryItems());
  });
  popup.appendChild(reviewMatrixItem);

  const reproductionPlanItem = doc.createXULElement("menuitem");
  reproductionPlanItem.id = `${config.addonRef}-tools-cnword-reproduction-plan`;
  reproductionPlanItem.setAttribute("label", "Build Reproduction Plan");
  reproductionPlanItem.addEventListener("command", () => {
    void openCNWordReproductionPlanForItems(getSelectedLibraryItems());
  });
  popup.appendChild(reproductionPlanItem);

  const compareItem = doc.createXULElement("menuitem");
  compareItem.id = `${config.addonRef}-tools-cnword-compare`;
  compareItem.setAttribute("label", "Compare Chinese Word Versions");
  compareItem.addEventListener("command", () => {
    const item = getSelectedLibraryItems()[0];
    if (item) {
      void openChineseWordVersionCompareForItem(item);
    }
  });
  popup.appendChild(compareItem);

  const privacyItem = doc.createXULElement("menuitem");
  privacyItem.id = `${config.addonRef}-tools-cnword-privacy-audit`;
  privacyItem.setAttribute("label", "Open CN Paper Studio Privacy Audit");
  privacyItem.addEventListener("command", () => {
    const items = getSelectedLibraryItems();
    if (items.length > 1) {
      void openCNWordPrivacyAuditForItems(items);
      return;
    }
    if (items[0]) {
      void openChineseWordPrivacyAuditForItem(items[0]);
    }
  });
  popup.appendChild(privacyItem);

  const exportItem = doc.createXULElement("menuitem");
  exportItem.id = `${config.addonRef}-tools-cnword-export-markdown-html`;
  exportItem.setAttribute("label", "Export Chinese Word Markdown/HTML");
  exportItem.addEventListener("command", () => {
    const item = getSelectedLibraryItems()[0];
    if (item) {
      void exportChineseWordMarkdownHtmlForItem(item);
    }
  });
  popup.appendChild(exportItem);
}

function isOpenExportDirectoryEvent(event: Event): boolean {
  const commandEvent = event as MouseEvent;
  return Boolean(commandEvent.altKey || commandEvent.ctrlKey);
}

function getSelectedLibraryItems(): Zotero.Item[] {
  const pane = ztoolkit.getGlobal("ZoteroPane");
  return ((pane?.getSelectedItems?.() || []) as Zotero.Item[]).filter(Boolean);
}

function allBatchKinds(): CNWordBatchTaskKind[] {
  return ["word", "report", "note", "index"];
}

async function withCollectionItems(
  context: _ZoteroTypes.MenuManager.LibraryMenuContext,
  callback: (items: Zotero.Item[]) => Promise<void>,
): Promise<void> {
  const items = await getCollectionContextItems(context);
  await callback(items);
}

async function getCollectionContextItems(
  context: _ZoteroTypes.MenuManager.LibraryMenuContext,
): Promise<Zotero.Item[]> {
  const row = context.collectionTreeRow as any;
  if (typeof row?.getItems === "function") {
    const rowItems = (await row.getItems()).filter(Boolean) as Zotero.Item[];
    if (rowItems.length) {
      return rowItems;
    }
  }
  const ref = row?.ref;
  if (typeof ref?.getChildItems === "function") {
    return ref.getChildItems(false, false) as Zotero.Item[];
  }
  return getSelectedLibraryItems();
}
