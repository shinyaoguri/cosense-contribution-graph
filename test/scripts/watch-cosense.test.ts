import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  type CheckResult,
  cspDirective,
  judgeHealth,
  openWatchSocket,
  overall,
  renderTable,
  runChecks,
  type WatchDependencies,
} from "../../scripts/watch-cosense.ts";
import type { SocketLike } from "../../src/userscript/cosense-socket.ts";

const NOW = Date.parse("2026-11-29T09:41:00Z");
const CHECKED = "2026-11-29T03:17:00.000Z";

const GOOD_CSP =
  "default-src 'self';img-src * data: blob:;connect-src 'self' i.gyazo.com wss://scrapbox.io;media-src *";

const PAGE = {
  id: "eb88d017a04ed1947862a8e6",
  title: "v1",
  commitId: "c0ffee",
  persistent: true,
  image: null,
  descriptions: [],
  user: { id: "638db09f370cc4002383fafe" },
  created: 1_789_369_616,
  lines: [{ id: "l1", text: "v1" }],
};

/** 送り手の数を古い順に並べた health。最後の 1 日は checked の当日 (数え終わっていない) */
function health(senders: readonly number[], checked: string | null = CHECKED) {
  const last = Date.parse("2026-11-29T00:00:00Z");
  return {
    checked,
    days: senders.map((n, i) => ({
      day: new Date(last - (senders.length - 1 - i) * 86_400_000).toISOString().slice(0, 10),
      senders: n,
    })),
  };
}

type Route = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;

/** URL のパスで応答を決める偽の fetch */
function fakeFetch(routes: Record<string, Route>): WatchDependencies["fetch"] {
  return async (url) => {
    const path = new URL(url).pathname;
    const route = routes[path];
    if (route instanceof Error) {
      throw route;
    }
    if (route === undefined) {
      return new Response("Not Found", { status: 404 });
    }
    const body = typeof route.body === "string" ? route.body : JSON.stringify(route.body ?? {});
    return new Response(body, { status: route.status ?? 200, headers: route.headers });
  };
}

/** 送られたパケットに `reply` で応える偽の WebSocket。開いた直後に `open` を送る */
function fakeSocket(
  open: string | null,
  reply: (sent: string) => string | undefined,
): WatchDependencies["openSocket"] {
  return () => {
    const listeners: Record<string, ((event: { data: unknown }) => void)[]> = {};
    const emit = (type: string, data?: unknown) => {
      for (const listener of listeners[type] ?? []) {
        listener({ data });
      }
    };
    const socket: SocketLike = {
      send(data) {
        const answer = reply(data);
        if (answer !== undefined) {
          queueMicrotask(() => emit("message", answer));
        }
      },
      close() {},
      addEventListener(type: string, listener: (event: { data: unknown }) => void) {
        listeners[type] ??= [];
        listeners[type].push(listener);
      },
    };
    setTimeout(() => (open === null ? emit("close") : emit("message", open)), 0);
    return socket;
  };
}

const OPEN = '0{"sid":"x","upgrades":[],"pingInterval":25000,"pingTimeout":20000}';
const guestSocket = fakeSocket(OPEN, (sent) =>
  sent.startsWith("40") ? '44{"message":"You are not logged in yet."}' : undefined,
);

const goodRoutes: Record<string, Route> = {
  "/cosense-grass/": { body: "<html>", headers: { "content-security-policy": GOOD_CSP } },
  "/api/users/me": { body: { isGuest: true } },
  "/api/pages/v2/cosense-grass/v1": { body: PAGE },
  "/api/projects/cosense-grass": { body: { id: "6aa79d10d6a3baa3ce3d8040" } },
  "/v1/health.json": { body: health([0, 1, 1, 0, 1, 0]) },
};

function deps(
  routes: Record<string, Route> = goodRoutes,
  openSocket = guestSocket,
): WatchDependencies {
  return {
    fetch: fakeFetch(routes),
    openSocket,
    now: () => NOW,
    workerOrigin: "https://grass.example",
  };
}

async function statusOf(name: string, d: WatchDependencies): Promise<CheckResult | undefined> {
  return (await runChecks(d)).find((r) => r.name === name);
}

describe("runChecks", () => {
  it("**今の仕様 (2026-11-29 の実測) なら全部 ok**", async () => {
    const results = await runChecks(deps());

    expect(results.map((r) => [r.name, r.status])).toEqual([
      ["csp", "ok"],
      ["rest.me", "ok"],
      ["rest.page-v2", "ok"],
      ["rest.page", "ok"],
      ["rest.project", "ok"],
      ["socket", "ok"],
      ["health", "ok"],
    ]);
    expect(overall(results)).toBe("ok");
  });

  it("**CSP から `img-src *` が消えたら ng** (ビーコンが送れない)", async () => {
    const csp = GOOD_CSP.replace("img-src * data: blob:", "img-src 'self' data: gyazo.com");
    const result = await statusOf(
      "csp",
      deps({ ...goodRoutes, "/cosense-grass/": { headers: { "content-security-policy": csp } } }),
    );

    expect(result?.status).toBe("ng");
  });

  it("**ページの JSON から作成者が消えたら ng** (UserScript の読み取り関数で判定する)", async () => {
    const { user: _, ...noUser } = PAGE;
    const result = await statusOf(
      "rest.page-v2",
      deps({ ...goodRoutes, "/api/pages/v2/cosense-grass/v1": { body: noUser } }),
    );

    expect(result?.status).toBe("ng");
  });

  it("**commitId が消えたら rest.page が ng** (commit が組めない)", async () => {
    const { commitId: _, ...noCommit } = PAGE;
    const result = await statusOf(
      "rest.page",
      deps({ ...goodRoutes, "/api/pages/v2/cosense-grass/v1": { body: noCommit } }),
    );

    expect(result?.status).toBe("ng");
  });

  it("**/api/users/me が guest でも id でもない形なら ng**、404 も ng", async () => {
    expect(
      (await statusOf("rest.me", deps({ ...goodRoutes, "/api/users/me": { body: { guest: 1 } } })))
        ?.status,
    ).toBe("ng");
    expect(
      (await statusOf("rest.me", deps({ ...goodRoutes, "/api/users/me": { status: 404 } })))
        ?.status,
    ).toBe("ng");
  });

  it("**取得そのものに失敗したら、5xx なら unknown** (仕様の変化とは言えない)", async () => {
    const results = await runChecks(
      deps({
        ...goodRoutes,
        "/cosense-grass/": new Error("ECONNRESET"),
        "/api/projects/cosense-grass": { status: 503 },
      }),
    );

    expect(results.find((r) => r.name === "csp")?.status).toBe("unknown");
    expect(results.find((r) => r.name === "rest.project")?.status).toBe("unknown");
    expect(overall(results)).toBe("unknown");
  });

  it("**WebSocket の open の形が変わったら ng**", async () => {
    const result = await statusOf(
      "socket",
      deps(
        goodRoutes,
        fakeSocket("0not-json", () => undefined),
      ),
    );

    expect(result?.status).toBe("ng");
  });

  it("**未ログインなのに名前空間に入れて commit が拒否されたら ng** (ログインの扱いが変わった)", async () => {
    const socket = fakeSocket(OPEN, (sent) => {
      if (sent.startsWith("40")) {
        return '40{"sid":"y"}';
      }
      return sent.startsWith("420") ? '430[{"error":{"name":"SocketIOError"}}]' : undefined;
    });

    expect((await statusOf("socket", deps(goodRoutes, socket)))?.status).toBe("ng");
  });

  it("**開く前に切れたら unknown** (通信の不調と見分けられない)", async () => {
    const result = await statusOf(
      "socket",
      deps(
        goodRoutes,
        fakeSocket(null, () => undefined),
      ),
    );

    expect(result?.status).toBe("unknown");
  });

  it("**health.json が 404 なら ng** (経路が消えた)", async () => {
    const { "/v1/health.json": _, ...noHealth } = goodRoutes;

    expect((await statusOf("health", deps(noHealth)))?.status).toBe("ng");
  });
});

describe("openWatchSocket", () => {
  it("**ブラウザと同じ Origin を名乗って開く** (無いと Cosense は 400 で断る。#278)", async () => {
    const server = createServer();
    const origin = new Promise<string | undefined>((resolve) => {
      server.on("upgrade", (request, socket) => {
        resolve(request.headers.origin);
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      openWatchSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`);

      expect(await origin).toBe("https://scrapbox.io");
    } finally {
      server.close();
    }
  });
});

describe("judgeHealth", () => {
  it("**数え終わった直近 3 日が 0 で、その前に送り手がいたら ng** (途絶)", () => {
    // 最後の 1 日 (当日) は数え終わっていないので見ない
    expect(judgeHealth(health([1, 1, 0, 0, 0, 5]), NOW).status).toBe("ng");
  });

  it("**0 が 2 日なら ok** (境界)", () => {
    expect(judgeHealth(health([1, 1, 1, 0, 0, 0]), NOW).status).toBe("ok");
  });

  it("**前からずっと 0 なら ok** (使っていないだけで、壊れたとは言えない)", () => {
    expect(judgeHealth(health(Array.from({ length: 14 }, () => 0)), NOW).status).toBe("ok");
  });

  it("**checked が 48 時間ちょうどなら ok、超えたら ng** (Cron が回っていない)", () => {
    const checked = Date.parse(CHECKED);
    const fresh = judgeHealth(health([1, 1, 1, 1]), checked + 48 * 3_600_000);
    const stale = judgeHealth(health([1, 1, 1, 1]), checked + 48 * 3_600_000 + 1);

    expect(fresh.status).toBe("ok");
    expect(stale.status).toBe("ng");
  });

  it("**Cron がまだ数えていない (checked が null) なら ng**", () => {
    expect(judgeHealth({ checked: null, days: [] }, NOW).status).toBe("ng");
  });

  it("**形が違えば ng**", () => {
    expect(judgeHealth({ checked: CHECKED }, NOW).status).toBe("ng");
    expect(judgeHealth("[]", NOW).status).toBe("ng");
  });
});

describe("cspDirective", () => {
  it("ディレクティブの値を並びのまま返し、無ければ undefined", () => {
    expect(cspDirective(GOOD_CSP, "img-src")).toEqual(["*", "data:", "blob:"]);
    expect(cspDirective(GOOD_CSP, "frame-src")).toBeUndefined();
  });
});

describe("renderTable", () => {
  it("**詳細の `|` を逃がす** (表が崩れない)", () => {
    const table = renderTable([{ name: "x", status: "ng", detail: "a|b" }]);

    expect(table.split("\n")).toHaveLength(3);
    expect(table).toContain("a\\|b");
  });
});
