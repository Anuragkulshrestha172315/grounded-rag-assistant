# 🧠 Grounded RAG Assistant

> **Credit:** Built on top of the open-source reference [saurabhtripathi7/VectorOps](https://github.com/saurabhtripathi7/VectorOps). The base architecture comes from that project. My own additions are listed under [My Contributions](#-my-contributions).

A full-stack RAG (Retrieval-Augmented Generation) chatbot that answers questions from your own documents with citations, built with React, TypeScript, Express, Gemini (with OpenAI fallback), ChromaDB, and MongoDB.

It combines semantic retrieval, lexical ranking, and streaming generation to deliver grounded answers with citations and resilient fallback behavior.

## 🛠️ My Contributions

Work in progress:

- [ ] Replace ChromaDB with MongoDB Vector Search (single database for metadata, vectors, and keyword search)
- [ ] Idempotent document ingestion (content-hash dedupe, no duplicate chunks on re-upload)
- [ ] Evaluation harness: Recall@k and MRR on a hand-made question set, comparing semantic vs hybrid retrieval
- [ ] Async ingestion queue (BullMQ + Redis)
- [ ] Docker Compose setup for the full local stack

## Project Overview

Grounded RAG Assistant is a full-stack knowledge system that lets users upload documents, index them into a vector store, and chat against that knowledge in real time.

## Core Highlights

- Hybrid search: semantic (70%) + lexical (30%) ranking
- Primary/fallback LLM flow: `gemini-2.5-flash` -> OpenAI fallback
- Security-aware response pipeline: policy checks, injection detection, semantic redaction
- Streaming UX with status updates and typing feedback
- Session persistence and chat history via MongoDB
- Vector retrieval via ChromaDB Cloud + Jina embeddings

## Tech Stack

| Layer       | Technology                                              |
| ----------- | ------------------------------------------------------- |
| Frontend    | React 19, TypeScript, Vite, Tailwind CSS, Framer Motion |
| Backend     | Express, Node.js, TypeScript                            |
| AI Runtime  | AI SDK (`streamText`, `useChat`)                        |
| Models      | Gemini 2.5 Flash (primary), OpenAI model fallback       |
| Embeddings  | Jina (`jina-embeddings-v2-base-en`)                     |
| Vector DB   | ChromaDB Cloud                                          |
| Persistence | MongoDB Atlas                                           |
| Search      | Hybrid: Chroma semantic + MiniSearch lexical            |

## Monorepo Structure

```
.
|- client/                 # React + Vite frontend
|- server/                 # Express API + RAG pipeline
|  |- scripts/             # Operational scripts (health checks)
|  |- src/
|     |- routes/           # chat, sessions, messages, injest, knowledge
|     |- lib/              # hybrid search, embeddings, ingestion, db helpers
|- docs/                   # architecture, API, environment, security
|- knowledge/              # local/sample knowledge files
|- package.json            # workspace scripts
```

## Architecture

High-level flow:

```
Ingestion:
Upload (.md/.txt/.pdf/.docx) -> /injest -> chunking (overlap)
  -> Jina embeddings -> ChromaDB (vectors + metadata)

Chat:
User Query -> Session Context -> Hybrid Search -> Safety Filters -> Gemini
                                                   -> OpenAI fallback (if needed)
-> Stream Response (SSE) -> Persist Messages -> Return Citations
```

Detailed system design: `docs/architecture.md`

## Features

### Chat and Retrieval

- Live streaming responses via SSE
- Citation-aware answers grounded in retrieved chunks
- Hybrid retrieval from ChromaDB + MiniSearch
- Top-K context assembly and score-based filtering

### Document Ingestion

- Upload and ingest `.md`, `.txt`, `.pdf`, `.docx`
- Chunking with overlap for retrieval quality
- Embedding generation through Jina API
- Metadata-rich storage in ChromaDB collection

### Reliability

- Automatic fallback when primary model fails or returns empty output
- Rate-limit aware model switching behavior
- `server/scripts/llm-health-check.mjs` to validate model availability

### Security Controls

- Input policy checks for restricted/sensitive patterns
- Prompt-injection pattern detection and filtering
- Semantic redaction for sensitive entities in context/output
- Output policy blocking for unsafe leakage scenarios

## API Overview

Base URL (local): `http://localhost:4000/api`

| Endpoint        | Method(s)       | Purpose                               |
| --------------- | --------------- | ------------------------------------- |
| `/chat`         | `POST`          | Stream LLM response with RAG context  |
| `/sessions`     | `GET`, `POST`   | List/create chat sessions             |
| `/messages/:id` | `GET`, `DELETE` | Fetch/delete session messages         |
| `/injest`       | `POST`          | Upload and ingest knowledge documents |
| `/knowledge`    | `GET`, `DELETE` | List/remove ingested knowledge files  |

Full reference: `docs/api-reference.md`

## Getting Started

### Prerequisites

- Node.js 18+
- npm 9+
- Accounts/API keys (free tiers work) for MongoDB Atlas, ChromaDB Cloud, Jina, and Google Gemini
- Optional OpenAI key for the fallback path

### 1) Clone and install

```bash
git clone https://github.com/Anuragkulshrestha172315/grounded-rag-assistant.git
cd grounded-rag-assistant
npm install
```

### 2) Configure environment

Create `server/.env` from `server/.env.example`:

```env
PORT=4000
CORS_ORIGIN=http://localhost:5173

MONGODB_URI=mongodb+srv://username:password@cluster.mongodb.net/?retryWrites=true&w=majority

CHROMA_API_KEY=your-chroma-api-key
CHROMA_TENANT=your-tenant-id
CHROMA_DATABASE=your-database-name

JINA_API_KEY=jina_xxxxxxxxxxxxx
GOOGLE_GENERATIVE_AI_API_KEY=AIzaSyxxxxxxxxxxxxxxxxxx

OPENAI_API_KEY=your-openai-api-key
OPENAI_FALLBACK_MODEL=openai/gpt-oss-120b:free
```

Optional `client/.env` (only if overriding the API base URL):

```env
VITE_API_BASE_URL=http://localhost:4000
```

### 3) Run in development

```bash
npm run dev
```

- Client: `http://localhost:5173`
- Server: `http://localhost:4000`

### 4) Build and start production server

```bash
npm run build
npm start
```

## Scripts

Root (`package.json`):

- `npm run dev` -> run client + server concurrently
- `npm run build` -> build client and server
- `npm run start` -> start built server
- `npm run lint` -> lint both workspaces

## Health Check

Validate primary and fallback model paths:

```bash
node server/scripts/llm-health-check.mjs
```

The script checks Gemini (`gemini-2.5-flash`) and the OpenAI fallback (`OPENAI_FALLBACK_MODEL`).

## Evaluation

Retrieval quality has not been measured yet for my version. Results (Recall@k, MRR, semantic vs hybrid) will be added here once the evaluation harness from [My Contributions](#-my-contributions) is complete.

## Documentation

- `docs/architecture.md`
- `docs/rag-pipeline.md`
- `docs/api-reference.md`
- `docs/security.md`
- `docs/components.md`
- `docs/environment.md`

## License

MIT. The base architecture is credited to [saurabhtripathi7](https://github.com/saurabhtripathi7/VectorOps).
