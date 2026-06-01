import { config } from "../../package.json";
import { getString } from "../utils/locale";
import {
  detectCNWordAutoTags,
  getCNWordReproducibilityScore,
} from "./cnword/studio";

export function registerExtraColumns() {
  // TEMP: Remove after Zotero 7.0.10
  const registerColumn =
    Zotero.ItemTreeManager.registerColumn ||
    Zotero.ItemTreeManager.registerColumns;
  const columns: _ZoteroTypes.ItemTreeManager.ItemTreeCustomColumnOptions[] = [
    {
      dataKey: "titleTranslation",
      label: getString("field-titleTranslation"),
      dataProvider: (item, dataKey) =>
        ztoolkit.ExtraField.getExtraField(item, "titleTranslation") || "",
      pluginID: config.addonID,
      zoteroPersist: ["width", "hidden", "sortDirection"],
    },
    {
      dataKey: "cnWordReproScore",
      label: getString("field-cnWordReproScore"),
      dataProvider: (item) => `${getCNWordReproducibilityScore(item)}`,
      pluginID: config.addonID,
      zoteroPersist: ["width", "hidden", "sortDirection"],
    },
    {
      dataKey: "cnWordReportStatus",
      label: getString("field-cnWordReportStatus"),
      dataProvider: (item) =>
        ztoolkit.ExtraField.getExtraField(item, "cnWordReportStatus") ||
        "pending",
      pluginID: config.addonID,
      zoteroPersist: ["width", "hidden", "sortDirection"],
    },
    {
      dataKey: "cnWordIndexStatus",
      label: getString("field-cnWordIndexStatus"),
      dataProvider: (item) =>
        ztoolkit.ExtraField.getExtraField(item, "cnWordIndexStatus") ||
        "pending",
      pluginID: config.addonID,
      zoteroPersist: ["width", "hidden", "sortDirection"],
    },
    {
      dataKey: "cnWordAutoTags",
      label: getString("field-cnWordAutoTags"),
      dataProvider: (item) =>
        Object.entries(detectCNWordAutoTags(item))
          .filter(([, enabled]) => enabled)
          .map(([key]) => key)
          .join(", "),
      pluginID: config.addonID,
      zoteroPersist: ["width", "hidden", "sortDirection"],
    },
  ];
  for (const column of columns) {
    registerColumn.apply(Zotero.ItemTreeManager, [column]);
  }
}
