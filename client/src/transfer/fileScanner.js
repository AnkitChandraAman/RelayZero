export async function scanDataTransferItems(items) {
  const results = [];
  const entries = [];

  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }

  async function traverse(entry, pathPrefix = "") {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) =>
        entry.file(resolve, reject)
      );
      results.push({
        file,
        relativePath: pathPrefix ? `${pathPrefix}/${file.name}` : file.name,
      });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const nextPrefix = pathPrefix ? `${pathPrefix}/${entry.name}` : entry.name;

      // readEntries() returns batches of up to 100 entries; loop until empty
      let batch;
      do {
        batch = await new Promise((resolve, reject) =>
          reader.readEntries(resolve, reject)
        );
        for (const child of batch) {
          await traverse(child, nextPrefix);
        }
      } while (batch.length > 0);
    }
  }

  for (const entry of entries) {
    await traverse(entry);
  }
  return results;
}

export function normalizeFileList(fileList) {
  return Array.from(fileList).map((file) => ({
    file,
    relativePath: file.webkitRelativePath || file.name,
  }));
}