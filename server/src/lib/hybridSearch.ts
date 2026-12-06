import { DEFAULT_COLLECTION_NAME, getOrCreateCollection } from "./chromaClient";
import { miniSearch } from "./lexicalIndex";

const SEMANTIC_WEIGHT = 0.7;
const LEXICAL_WEIGHT = 0.3;
const CANDIDATE_POOL_SIZE = 10;
const TOP_K = 5;

export type HybridSearchResult = {
  content: string;
  meta?: {
    filePath?: string;
  };
  score: number;
  source: "semantic" | "lexical" | "hybrid";
  finalScore: number;
};

type SemanticDocRaw = {
  content: string | null;
  meta: { filePath?: string } | undefined;
  score: number;
  source: "semantic";
};

type SemanticDoc = {
  content: string;
  meta: { filePath?: string } | undefined;
  score: number;
  source: "semantic";
};

function chunkKey(filePath: string | undefined, content: string): string {
  return `${filePath ?? "unknown"}::${content.trim()}`;
}

export async function hybridSearch(query: string): Promise<HybridSearchResult[]> {
  const start = Date.now();
  if (!query.trim()) {
    console.info("[hybridSearch] empty query");
    return [];
  }
  console.info("[hybridSearch] start", { queryLength: query.length });

  const lexicalRaw = miniSearch
    .search(query, {
      prefix: true,
    })
    .slice(0, CANDIDATE_POOL_SIZE);
  console.info("[hybridSearch] lexical", { count: lexicalRaw.length });

  const semanticStart = Date.now();
  const collection = await getOrCreateCollection(DEFAULT_COLLECTION_NAME);
  const semanticResults = await collection.query({
    queryTexts: [query],
    nResults: CANDIDATE_POOL_SIZE,
    include: ["documents", "metadatas", "distances"],
  });
  console.info("[hybridSearch] semantic", {
    count: semanticResults.documents?.[0]?.length ?? 0,
    ms: Date.now() - semanticStart,
  });

  const semanticDocs: SemanticDoc[] =
    semanticResults.documents?.[0]
      ?.map((doc, i): SemanticDocRaw => ({
        content: doc,
        meta: semanticResults?.metadatas?.[0]?.[i] ?? undefined,
        score: Math.max(0, Math.min(1, 1 - (semanticResults?.distances?.[0]?.[i] ?? 1))),
        source: "semantic" as const,
      }))
      .filter((doc): doc is SemanticDoc => doc.content != null) ?? [];

  const maxLexicalScore = lexicalRaw.reduce((max, r) => Math.max(max, r.score), 0);

  const mergedByKey = new Map<
    string,
    {
      content: string;
      meta?: { filePath?: string };
      semanticScore: number;
      lexicalScore: number;
      hasSemantic: boolean;
      hasLexical: boolean;
    }
  >();

  for (const doc of semanticDocs) {
    const key = chunkKey(doc.meta?.filePath, doc.content);
    const existing = mergedByKey.get(key);
    if (existing) {
      existing.semanticScore = Math.max(existing.semanticScore, doc.score);
      existing.hasSemantic = true;
    } else {
      mergedByKey.set(key, {
        content: doc.content,
        meta: doc.meta,
        semanticScore: doc.score,
        lexicalScore: 0,
        hasSemantic: true,
        hasLexical: false,
      });
    }
  }

  for (const r of lexicalRaw) {
    const normScore = maxLexicalScore > 0 ? r.score / maxLexicalScore : 0;
    const key = chunkKey(r.filePath, r.content);
    const existing = mergedByKey.get(key);
    if (existing) {
      existing.lexicalScore = Math.max(existing.lexicalScore, normScore);
      existing.hasLexical = true;
    } else {
      mergedByKey.set(key, {
        content: r.content,
        meta: { filePath: r.filePath },
        semanticScore: 0,
        lexicalScore: normScore,
        hasSemantic: false,
        hasLexical: true,
      });
    }
  }

  const ranked: HybridSearchResult[] = Array.from(mergedByKey.values())
    .map((entry) => {
      const finalScore =
        entry.semanticScore * SEMANTIC_WEIGHT + entry.lexicalScore * LEXICAL_WEIGHT;
      const source: HybridSearchResult["source"] =
        entry.hasSemantic && entry.hasLexical
          ? "hybrid"
          : entry.hasSemantic
          ? "semantic"
          : "lexical";

      return {
        content: entry.content,
        meta: entry.meta,
        score: entry.hasSemantic ? entry.semanticScore : entry.lexicalScore,
        source,
        finalScore,
      };
    })
    .sort((a, b) => b.finalScore - a.finalScore)
    .slice(0, TOP_K);

  console.info("[hybridSearch] end", {
    candidates: mergedByKey.size,
    returned: ranked.length,
    ms: Date.now() - start,
  });
  return ranked;
}
