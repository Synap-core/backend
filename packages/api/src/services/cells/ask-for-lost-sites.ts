/**
 * An update that took a cell's websites with it (`DefinedCell.lostSites`: a
 * package's new version, a draft made live) leaves the request for them open,
 * so the person is asked and nothing breaks in silence. The update stands
 * whether or not the request could be filed.
 */
import { createLogger } from "@synap-core/core";
import type { DefinedCell } from "./define-cell.js";

const logger = createLogger({ module: "cell-lost-sites" });

export async function askForLostSites(
  cell: DefinedCell,
  userId: string
): Promise<void> {
  if (!cell.lostSites?.length) return;
  try {
    const { requestCellSites } = await import("./cell-sites-request.js");
    await requestCellSites({ cellId: cell.id, asked: cell.lostSites, userId });
  } catch (err) {
    logger.warn(
      { err, typeKey: cell.typeKey },
      "The request for the websites a cell lost could not be filed"
    );
  }
}
