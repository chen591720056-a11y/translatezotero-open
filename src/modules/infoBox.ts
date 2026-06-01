import { getPref } from "../utils/prefs";
import {
  detectCNWordAutoTags,
  getCNWordReproducibilityScore,
} from "./cnword/studio";

export { registerItemPaneInfoRows };

function registerItemPaneInfoRows() {
  if (!Zotero.ItemPaneManager.registerInfoRow) {
    return;
  }

  if (getPref("showItemBoxTitleTranslation") !== false) {
    Zotero.ItemPaneManager.registerInfoRow({
      rowID: "titleTranslation",
      pluginID: addon.data.config.addonID,
      label: {
        l10nID: `${addon.data.config.addonRef}-field-titleTranslation`,
      },
      onGetData: (options) => {
        return (
          ztoolkit.ExtraField.getExtraField(options.item, "titleTranslation") ||
          ""
        );
      },
      onSetData: (options) => {
        ztoolkit.ExtraField.setExtraField(
          options.item,
          "titleTranslation",
          options.value,
        );
      },
      position: "start",
      editable: true,
    });
  }

  if (getPref("showItemBoxAbstractTranslation") !== false) {
    Zotero.ItemPaneManager.registerInfoRow({
      rowID: "abstractTranslation",
      pluginID: addon.data.config.addonID,
      label: {
        l10nID: `${addon.data.config.addonRef}-field-abstractTranslation`,
      },
      onGetData: (options) => {
        return (
          ztoolkit.ExtraField.getExtraField(
            options.item,
            "abstractTranslation",
          ) || ""
        );
      },
      onSetData: (options) => {
        ztoolkit.ExtraField.setExtraField(
          options.item,
          "abstractTranslation",
          options.value,
        );
      },
      position: "afterCreators",
      editable: true,
      multiline: true,
    });
  }

  if (getPref("showItemBoxCNWordStatus") !== false) {
    Zotero.ItemPaneManager.registerInfoRow({
      rowID: "cnWordReproScore",
      pluginID: addon.data.config.addonID,
      label: {
        l10nID: `${addon.data.config.addonRef}-field-cnWordReproScore`,
      },
      onGetData: (options) => `${getCNWordReproducibilityScore(options.item)}/100`,
      position: "end",
      editable: false,
    });

    Zotero.ItemPaneManager.registerInfoRow({
      rowID: "cnWordReportStatus",
      pluginID: addon.data.config.addonID,
      label: {
        l10nID: `${addon.data.config.addonRef}-field-cnWordReportStatus`,
      },
      onGetData: (options) =>
        ztoolkit.ExtraField.getExtraField(options.item, "cnWordReportStatus") ||
        "pending",
      onSetData: (options) => {
        ztoolkit.ExtraField.setExtraField(
          options.item,
          "cnWordReportStatus",
          options.value,
        );
      },
      position: "end",
      editable: true,
    });

    Zotero.ItemPaneManager.registerInfoRow({
      rowID: "cnWordIndexStatus",
      pluginID: addon.data.config.addonID,
      label: {
        l10nID: `${addon.data.config.addonRef}-field-cnWordIndexStatus`,
      },
      onGetData: (options) =>
        ztoolkit.ExtraField.getExtraField(options.item, "cnWordIndexStatus") ||
        "pending",
      onSetData: (options) => {
        ztoolkit.ExtraField.setExtraField(
          options.item,
          "cnWordIndexStatus",
          options.value,
        );
      },
      position: "end",
      editable: true,
    });

    Zotero.ItemPaneManager.registerInfoRow({
      rowID: "cnWordAutoTags",
      pluginID: addon.data.config.addonID,
      label: {
        l10nID: `${addon.data.config.addonRef}-field-cnWordAutoTags`,
      },
      onGetData: (options) =>
        Object.entries(detectCNWordAutoTags(options.item))
          .filter(([, enabled]) => enabled)
          .map(([key]) => key)
          .join(", ") || "none",
      position: "end",
      editable: false,
    });
  }
}
