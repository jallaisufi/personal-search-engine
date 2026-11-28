"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { api, ApiError, type SearchResponse, type SearchResult, type Stats } from "@/lib/api";
import AskPanel from "./AskPanel";
import DocumentPreview from "./DocumentPreview";
import ResultItem from "./ResultItem";

type Mode = "search" | "ask";

type State =
  | { kind: "idle" }
  | { kind: "loading"; previous: SearchResponse | null }
  | { kind: "done"; response: SearchResponse }
  | { kind: "error"; message: string };

const DEBOUNCE_MS = 250;

export default function SearchApp() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const mode: Mode = params.get("mode") === "ask" ? "ask" : "search";
  // Each tab keeps its own text in the URL, so switching tabs (or reloading) keeps both.
  const searchQuery = params.get("q") ?? "";
  const askQuestion = params.get("ask") ?? "";

  const urlFor = useCallback(
    (next: { mode: Mode; q: string; ask: string }) => {
      const query = new URLSearchParams();
      if (next.mode === "ask") query.set("mode", "ask");
      if (next.q) query.set("q", next.q);
      if (next.ask) query.set("ask", next.ask);
      const qs = query.toString();
      return qs ? `${pathname}?${qs}` : pathname;
    },
    [pathname],
  );

  const [searchInput, setSearchInput] = useState(searchQuery);
  const [askInput, setAskInput] = useState(askQuestion);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [stats, setStats] = useState<Stats | null>(null);
  const [selected, setSelected] = useState<Record<Mode, SearchResult | null>>({
    search: null,
    ask: null,
  });
  const lastResponse = useRef<SearchResponse | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const select = useCallback(
    (result: SearchResult | null) => setSelected((current) => ({ ...current, [mode]: result })),
    [mode],
  );

  useEffect(() => {
    api.stats().then(setStats).catch(() => setStats(null));
  }, []);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, [mode]);

  // Find passages: results update as you type (debounced). Ask waits for Enter, because
  // each question runs the language model.
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === searchQuery) return;
    const timer = setTimeout(() => {
      router.replace(urlFor({ mode, q: trimmed, ask: askQuestion }), { scroll: false });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, searchQuery, askQuestion, mode, router, urlFor]);

  // Run the search when its own query changes. Switching tabs doesn't re-run it.
  useEffect(() => {
    setSelected((current) => ({ ...current, search: null }));
    if (!searchQuery) {
      setState({ kind: "idle" });
      return;
    }
    const controller = new AbortController();
    setState({ kind: "loading", previous: lastResponse.current });
    api
      .search(searchQuery, controller.signal)
      .then((response) => {
        lastResponse.current = response;
        setState({ kind: "done", response });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof ApiError ? error.message : "Search failed unexpectedly.";
        setState({ kind: "error", message });
      });
    return () => controller.abort();
  }, [searchQuery]);

  const closePreview = useCallback(() => select(null), [select]);

  const switchTo = (next: Mode) =>
    router.replace(urlFor({ mode: next, q: searchInput.trim(), ask: askQuestion }), {
      scroll: false,
    });

  const response =
    state.kind === "done" ? state.response : state.kind === "loading" ? state.previous : null;
  const input = mode === "ask" ? askInput : searchInput;
  const shown = selected[mode];

  return (
    <>
      <form
        className="search-form"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          const next =
            mode === "ask"
              ? { mode, q: searchQuery, ask: askInput.trim() }
              : { mode, q: searchInput.trim(), ask: askQuestion };
          router.replace(urlFor(next), { scroll: false });
        }}
      >
        <div className="mode-switch" role="group" aria-label="Mode">
          <button type="button" aria-pressed={mode === "search"} onClick={() => switchTo("search")}>
            Find passages
          </button>
          <button type="button" aria-pressed={mode === "ask"} onClick={() => switchTo("ask")}>
            Ask a question
          </button>
        </div>
        <label htmlFor="q" className="visually-hidden">
          {mode === "ask" ? "Ask a question about your documents" : "Search your documents"}
        </label>
        <input
          ref={inputRef}
          id="q"
          className="search-input"
          type="search"
          autoComplete="off"
          autoFocus
          enterKeyHint={mode === "ask" ? "send" : "search"}
          placeholder={mode === "ask" ? "When is the design review?" : "Where did I read about…"}
          value={input}
          onChange={(event) =>
            mode === "ask" ? setAskInput(event.target.value) : setSearchInput(event.target.value)
          }
        />
        <p className="search-meta" aria-live="polite">
          {mode === "search" ? (
            <SearchMeta state={state} stats={stats} />
          ) : (
            askQuestion !== askInput.trim() && askInput.trim() && <>Press Enter to ask</>
          )}
        </p>
      </form>

      <div className={`workspace${shown ? " has-preview" : ""}`}>
        {/* Both tabs stay mounted and are only hidden, so each keeps its results and answer. */}
        <div hidden={mode !== "ask"}>
          {askQuestion ? (
            <AskPanel
              question={askQuestion}
              selectedChunk={selected.ask?.chunk_id ?? null}
              onOpenSource={(source) => setSelected((current) => ({ ...current, ask: source }))}
            />
          ) : (
            <p className="message">
              Ask in your own words. The answer is written only from passages in your documents,
              with numbered links to each source.
            </p>
          )}
        </div>

        <section aria-label="Results" hidden={mode !== "search"}>
          {state.kind === "error" && (
            <p className="message" role="alert">
              <strong>{state.message}</strong> Run <code>docker compose ps</code> to see which
              services are up.
            </p>
          )}

          {state.kind === "idle" && <IdleMessage stats={stats} />}

          {response && response.results.length === 0 && state.kind === "done" && (
            <p className="message">
              No passages match <strong>{response.query}</strong>. Try fewer words or describe the
              topic differently.
            </p>
          )}

          {response && response.results.length > 0 && (
            <ol className="results">
              {response.results.map((result) => (
                <ResultItem
                  key={result.chunk_id}
                  result={result}
                  selected={selected.search?.chunk_id === result.chunk_id}
                  onOpen={() => setSelected((current) => ({ ...current, search: result }))}
                />
              ))}
            </ol>
          )}
        </section>

        {shown && <DocumentPreview key={mode} hit={shown} onClose={closePreview} />}
      </div>
    </>
  );
}

function SearchMeta({ state, stats }: { state: State; stats: Stats | null }) {
  if (state.kind === "loading") return <>Searching…</>;
  if (state.kind === "done") {
    const n = state.response.results.length;
    return (
      <>
        {n} {n === 1 ? "passage" : "passages"} in {Math.round(state.response.took_ms)} ms
        {state.response.cached && ", from cache"}
      </>
    );
  }
  if (stats) {
    const docs = stats.documents.indexed ?? 0;
    return (
      <>
        Searching {docs} {docs === 1 ? "document" : "documents"} ({stats.chunks} passages)
      </>
    );
  }
  return null;
}

function IdleMessage({ stats }: { stats: Stats | null }) {
  if (stats && (stats.documents.indexed ?? 0) === 0) {
    return (
      <p className="message">
        Nothing is indexed yet. Put files in the folder set as <code>LOCAL_DOCS_PATH</code>; PDF,
        Word, Markdown and text files are picked up within a minute.
      </p>
    );
  }
  return (
    <p className="message">
      Search by meaning or by exact words. Each result shows the document, section and page where
      the passage appears.
    </p>
  );
}
