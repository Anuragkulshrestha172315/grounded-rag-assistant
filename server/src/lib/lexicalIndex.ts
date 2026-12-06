import MiniSearch from "minisearch";

export type LexicalDoc = {
  id: string;
  content: string;
  filePath: string;
};

export const miniSearch = new MiniSearch({
  fields: ["content"],
  storeFields: ["content", "filePath"],
  searchOptions: {
    boost: {
      content: 2,
    },
    fuzzy: 0.2,
  },
});

const filePathDocIds = new Map<string, string[]>();

export function removeFromLexicalIndexByFilePath(filePath: string) {
  const existingIds = filePathDocIds.get(filePath);
  if (!existingIds || existingIds.length === 0) return;

  for (const id of existingIds) {
    if (miniSearch.has(id)) {
      miniSearch.discard(id);
    }
  }
  filePathDocIds.delete(filePath);
}

export function addToLexicalIndex(docs: LexicalDoc[]) {
  if (docs.length === 0) return;
  for (const doc of docs) {
    if (miniSearch.has(doc.id)) {
      miniSearch.discard(doc.id);
    }
    const ids = filePathDocIds.get(doc.filePath) ?? [];
    if (!ids.includes(doc.id)) {
      ids.push(doc.id);
      filePathDocIds.set(doc.filePath, ids);
    }
  }
  miniSearch.addAll(docs);
}

export function replaceInLexicalIndex(filePath: string, docs: LexicalDoc[]) {
  removeFromLexicalIndexByFilePath(filePath);
  addToLexicalIndex(docs);
}
