import { useState } from "react";
import type { PortableDataset } from "../../domain/index.ts";
import {
  createCanonicalExport,
  serializeCanonicalExport,
} from "../../domain/import-export/index.ts";
import { Button } from "../../design-system/index.ts";
import { createBrowserFileShare } from "./runtime-helpers.ts";

// Keep recovery independent from local history, export actors and syncing.
// The portable dataset can be validated by the ordinary JSON import flow.
export function RecoveryDownload({ dataset, generation, source }: {
  dataset: PortableDataset;
  generation?: number;
  source: "local" | "drive";
}) {
  const [download, setDownload] = useState<"idle" | "saving" | "error">("idle");
  const save = async () => {
    if (download === "saving") return;
    setDownload("saving");
    try {
      const exportedAt = new Date().toISOString();
      const json = serializeCanonicalExport(
        createCanonicalExport({ dataset, generation, exportedAt }),
      );
      await createBrowserFileShare().save({
        name: "dibwyl-" + (source === "drive" ? "drive" : "recovery") + "-" +
          exportedAt.slice(0, 10) + ".json",
        mimeType: "application/json",
        bytes: new TextEncoder().encode(json),
      });
      setDownload("idle");
    } catch {
      setDownload("error");
    }
  };
  return (
    <>
      <Button onPress={() => void save()} pending={download === "saving"}>
        {source === "drive" ? "Download Drive JSON" : "Download recovery JSON"}
      </Button>
      {download === "error" && (
        <div role="alert">
          Couldn’t download the file. Check available space and try again.
        </div>
      )}
    </>
  );
}
