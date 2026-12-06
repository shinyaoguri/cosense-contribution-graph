#!/usr/bin/env bash
# 配布ページ (Cosense の公開プロジェクト /cosense-grass) の script.js が、手元で作ったバンドルと
# バイト単位で一致するかを見る (Issue #47)。同じ commit から作ったバンドルは一致する。
#
# **比べる前に、手元のバンドルから末尾の改行 1 つを落とす** (Issue #105)。Cosense はページを行の配列で
# 持つので、配信される script.js には末尾の改行が無い。落とさずに比べると**どれだけ正しく貼っても
# 永久に「違う」と言い続ける** (実際 #60 はそれで開いたままだった)。
#
#   scripts/check-distribution.sh <page> <bundle>
#
# **比べるのは先頭の指紋の行 (`// cosense-grass build ...`) を除いた本体** (scripts/bundle-fingerprint.ts)。
# 指紋には commit が入り、コードが同じでも main が進むたびに変わる。含めて比べると、docs だけの commit でも
# 「古い」と知らせ、`npm run paste:build` が同じコードを貼り直す。配布ページの指紋が自分の本体と合わなければ、
# 手で編集されたなどで指紋を信じられないので、そう添える (一致の判定は本体で行うので変わらない)。
#
# **`v1` が 1 行の import (ポインタ) なら、行き先のページを 1 段だけ辿って比べる** (ADR-0005 の 2026-11-29 の改訂、#255)。
# `v1` は `import "/api/code/cosense-grass/b-<build>/script.js";` だけを持ち、本体はビルドごとのページにある。
# 行き先もポインタなら辿らずに判定できないとする (`pointer_loop`)。
#
# 終了コード: 0 = 一致 / 1 = 違う (配布ページが古い) / 2 = 判定できなかった
#
# **判定できなかったときも結果を書き出す** (Issue #238)。以前は取得に失敗した時点で何も書かずに
# 終わっていたので、呼び手 (distribution.yml) は Issue を立てられず、赤い run だけが残って
# 7 日間誰にも届かなかった。`result=unknown` と `reason` を書き出し、知らせる判断は呼び手に渡す。
#
#   reason  page_missing   ページが無い (削除された。`persistent: false` も含む)
#           code_missing   ページはあるが script.js のコードブロックが配信されていない (空も含む)
#           http_<状態>    配信物が 200 以外を返した
#           fetch_failed   取得そのものに失敗した (通信・DNS・file:// の不在)
#           pointer_loop   ポインタの行き先もポインタだった (辿るのは 1 段だけ)
#           bundle_missing 手元のバンドルが無い
#
# **外部 URL を見るので `npm run check` からは呼ばない** (check-links.sh と同じ方針)。
# 呼ぶのは .github/workflows/distribution.yml だけで、required の検査にしない。
#
# 環境変数
# - DISTRIBUTION_BASE  取得先のベース (既定 https://scrapbox.io/api/code/cosense-grass)。
#                      ローカルで file:// を指して一致・不一致を試すため
# - GITHUB_OUTPUT / GITHUB_STEP_SUMMARY  あれば結果を書く (Actions の中)
set -euo pipefail

page="${1:?ページ名を渡す (例: dev)}"
bundle="${2:?バンドルのパスを渡す (例: dist/userscript.js)}"
base="${DISTRIBUTION_BASE:-https://scrapbox.io/api/code/cosense-grass}"

url="${base}/${page}/script.js"
# ポインタを辿ったときの行き先 (無ければ空)。表示と GITHUB_OUTPUT の `target` に使う
target=""

# **判定できなかったことを、結果として書き出してから終わる** (Issue #238)。
# 呼び手がこれを読んで Issue にする。黙って exit 2 すると、赤い run 以外に知らせる手段が無くなる
report_unknown() {
  local reason="$1" detail="$2"
  echo "NG: ${detail}" >&2
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
    {
      echo "result=unknown"
      echo "reason=${reason}"
      echo "detail=${detail}"
      echo "url=${url}"
    } >>"$GITHUB_OUTPUT"
  fi
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    {
      echo "### NG: 配布ページ ${page} を判定できなかった"
      echo
      echo "- 理由: \`${reason}\`"
      echo "- ${detail}"
    } >>"$GITHUB_STEP_SUMMARY"
  fi
  exit 2
}

if [[ ! -f "$bundle" ]]; then
  report_unknown bundle_missing "バンドル ${bundle} が無い (npm run build:userscript を先に走らせる)"
fi

sha256() {
  if command -v sha256sum >/dev/null; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

bytes() {
  wc -c <"$1" | tr -d ' '
}

# ページ自体があるか。`/api/code/...` の 404 は、ページが消えたときとコードブロックが無いときの
# 両方で起きるので、ページ API の `persistent` で分ける (消したページは `false` で返る)。
# **http(s) のときだけ見る。** テストの `file://` には対応するページ API が無いので unknown を返す
page_state() {
  local name="$1"
  local pages_base="${base/\/api\/code\//\/api\/pages\/}"
  if [[ "$pages_base" != http://* && "$pages_base" != https://* ]]; then
    echo unknown
    return
  fi
  local body code
  body="$(mktemp)"
  code="$(curl -sS --max-time 30 -o "$body" -w '%{http_code}' \
    "${pages_base}/${name}?nocache=$(date +%s)")" || code="000"
  if [[ "$code" == "200" ]] && grep -q '"persistent":[[:space:]]*true' "$body"; then
    echo present
  elif [[ "$code" == "200" || "$code" == "404" ]]; then
    echo missing
  else
    echo unknown
  fi
  rm -f "$body"
}

# **キャッシュを避けるクエリを付ける。** /api/code/... はエッジに 2 時間キャッシュされ (research §2)、
# 付けないと貼った直後から最長 2 時間は古い中身を見て「古い」と誤って知らせる。
# 利用者に届くまでの遅れは見ない (利用者が同じキャッシュを通るかは未確認)
#
# fetch_code <ページ名> <保存先>。取れなければ理由を書き出して終わる
fetch_code() {
  local name="$1" out="$2" status
  url="${base}/${name}/script.js"
  status="$(curl -sS --max-time 30 -o "$out" -w '%{http_code}' "${url}?nocache=$(date +%s)")" || {
    report_unknown fetch_failed "${url} を取得できなかった"
  }
  # file:// は状態コードを持たない (000)
  if [[ "$status" != "200" && ! ( "$url" == file://* && "$status" == "000" ) ]]; then
    # **404 はページが消えたときにも起きる。** 原因を分けないと、貼り忘れと取り違える (Issue #238)
    if [[ "$status" == "404" ]]; then
      case "$(page_state "$name")" in
        missing)
          report_unknown page_missing "配布ページ ${name} がプロジェクトに無い (削除されたか、まだ作られていない)"
          ;;
        present)
          report_unknown code_missing "配布ページ ${name} はあるが、script.js のコードブロックが配信されていない (中身が空のコード記法は配信されない)"
          ;;
      esac
    fi
    report_unknown "http_${status}" "${url} が ${status} を返した"
  fi
}

# 中身がポインタの 1 行だけなら、行き先のページ名を出す (でなければ何も出さない)
pointer_target() {
  perl -0ne 'print $1 if /\Aimport "\/api\/code\/cosense-grass\/([A-Za-z0-9_-]+)\/script\.js";?\n?\z/' "$1"
}

fetched="$(mktemp)"
fetch_code "$page" "$fetched"

target="$(pointer_target "$fetched")"
if [[ -n "$target" ]]; then
  fetch_code "$target" "$fetched"
  if [[ -n "$(pointer_target "$fetched")" ]]; then
    report_unknown pointer_loop "${page} の行き先 ${target} もポインタだった (辿るのは 1 段だけ)"
  fi
fi
# 表示用のページ名。ポインタなら「v1 → b-…」
shown="${page}${target:+ → ${target}}"

# 指紋の行と末尾の改行 1 つを落とした本体で比べる (上記)。指紋の本体も同じ形から計算している
normalized="$(mktemp)"
page_body="$(mktemp)"
trap 'rm -f "$fetched" "$normalized" "$page_body"' EXIT
body() {
  perl -0pe 's/\A\/\/ cosense-grass build [^\n]*\n//; s/\n\z//' "$1"
}
body "$bundle" >"$normalized"
body "$fetched" >"$page_body"

# 先頭行の指紋 (無ければ空)。表示用で、一致の判定には使わない
fingerprint() {
  head -n 1 "$1" | perl -ne 'print $1 if /^\/\/ cosense-grass build (.*)$/'
}
bundle_fingerprint="$(fingerprint "$bundle")"
page_fingerprint="$(fingerprint "$fetched")"

bundle_sha="$(sha256 "$normalized")"
bundle_bytes="$(bytes "$normalized")"
page_sha="$(sha256 "$page_body")"
page_bytes="$(bytes "$page_body")"

if [[ "$bundle_sha" == "$page_sha" ]]; then
  result="fresh"
  message="OK: 配布ページ ${shown} は手元のバンドルと一致する"
else
  result="stale"
  message="NG: 配布ページ ${shown} が手元のバンドルと違う"
fi

echo "$message"
echo "  バンドル     ${bundle_sha} (${bundle_bytes} バイト。指紋の行と末尾の改行を落とした姿)"
echo "               build ${bundle_fingerprint:-(指紋なし)}"
echo "  配布ページ   ${page_sha} (${page_bytes} バイト) ${url}"
echo "               build ${page_fingerprint:-(指紋なし)}"
# 配布ページの指紋が自分の本体と合うか。合わなければ、ページを見た人が指紋を信じると取り違える
if [[ -n "$page_fingerprint" && "${page_fingerprint:0:12}" != "${page_sha:0:12}" ]]; then
  echo "  注意: 配布ページの指紋 ${page_fingerprint:0:12} が本体 (${page_sha:0:12}) と合わない。手で編集されたかもしれない"
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  {
    echo "result=${result}"
    echo "url=${url}"
    [[ -z "$target" ]] || echo "target=${target}"
    echo "bundle_sha=${bundle_sha}"
    echo "bundle_bytes=${bundle_bytes}"
    echo "page_sha=${page_sha}"
    echo "page_bytes=${page_bytes}"
    echo "bundle_fingerprint=${bundle_fingerprint}"
    echo "page_fingerprint=${page_fingerprint}"
  } >>"$GITHUB_OUTPUT"
fi
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo "### ${message}"
    echo
    echo "| | SHA-256 | バイト | 指紋 |"
    echo "|---|---|---|---|"
    echo "| main から作ったバンドル (指紋の行と末尾の改行を落とした姿) | \`${bundle_sha}\` | ${bundle_bytes} | \`${bundle_fingerprint:-なし}\` |"
    echo "| [${shown}](${url}) | \`${page_sha}\` | ${page_bytes} | \`${page_fingerprint:-なし}\` |"
  } >>"$GITHUB_STEP_SUMMARY"
fi

[[ "$result" == "fresh" ]] || exit 1
