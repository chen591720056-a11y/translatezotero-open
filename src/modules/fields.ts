export { registerCustomFields };

function registerCustomFields() {
  ztoolkit.FieldHook.register(
    "getField",
    "titleTranslation",
    (
      field: string,
      unformatted: boolean,
      includeBaseMapped: boolean,
      item: Zotero.Item,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
      original: Function,
    ) => {
      return ztoolkit.ExtraField.getExtraField(item, field) || "";
    },
  );

  ztoolkit.FieldHook.register(
    "getField",
    "abstractTranslation",
    (
      field: string,
      unformatted: boolean,
      includeBaseMapped: boolean,
      item: Zotero.Item,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
      original: Function,
    ) => {
      return ztoolkit.ExtraField.getExtraField(item, field) || "";
    },
  );

  for (const fieldName of ["cnWordReportStatus", "cnWordIndexStatus"]) {
    ztoolkit.FieldHook.register(
      "getField",
      fieldName,
      (
        field: string,
        unformatted: boolean,
        includeBaseMapped: boolean,
        item: Zotero.Item,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        original: Function,
      ) => {
        return ztoolkit.ExtraField.getExtraField(item, field) || "";
      },
    );
  }
}
