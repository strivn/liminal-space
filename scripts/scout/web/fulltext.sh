#!/usr/bin/env bash
# Full text of an item
set -euo pipefail

SCRIPTS=$(dirname -- "$0")
LIB="$SCRIPTS/../../lib"
# One node start reads constants
constants=$(node -e '
  const constants = require(require("node:path").resolve(process.argv[1]));
  const names = ["arxivPdf", "doiBase", "userAgent", "curlTimeoutSeconds", "converterTimeoutSeconds"];
  process.stdout.write(names.map((name) => String(constants[name])).join("\n"));
' -- "$LIB/constants.json")
{
  IFS= read -r arxiv_pdf_default
  IFS= read -r doi_base_default
  IFS= read -r USER_AGENT
  IFS= read -r CURL_TIMEOUT_SECONDS
  IFS= read -r converter_timeout_default
} <<< "$constants"
ARXIV_PDF_BASE=${ARXIV_PDF_BASE:-$arxiv_pdf_default}
DOI_BASE=${DOI_BASE:-$doi_base_default}
CONVERTER_TIMEOUT_SECONDS=${CONVERTER_TIMEOUT_SECONDS:-$converter_timeout_default}
# Exit status after SIGALRM
TIMED_OUT=142
MAX_REDIRECTS=5
# Cap download at 100 MB
MAX_DOWNLOAD_BYTES=$((100 * 1024 * 1024))
# CURLE_FILESIZE_EXCEEDED exit code
CURL_TOO_LARGE=63
CHALLENGE_MAX_CHARACTERS=3000

# New and old arXiv ids
ARXIV_ID_PATTERN='^([0-9]{4}\.[0-9]{4,5}|[a-z][a-z-]*(\.[A-Z]{2})?/[0-9]{7})(v[0-9]+)?$'
ARXIV_URL_PATTERN='^https?://(www\.)?arxiv\.org/(abs|pdf)/(.+)$'

content_type=''
fetch_error=''

# Deleted on exit
download=''
remove_download() {
  if [[ -n $download ]]; then
    rm -f -- "$download"
  fi
}
trap remove_download EXIT

fail() {
  echo "fulltext.sh: $1" >&2
  exit 1
}

# Time limit; macOS lacks timeout.
run_limited() {
  perl -e 'alarm shift; exec @ARGV or die "$!\n"' -- "$CONVERTER_TIMEOUT_SECONDS" "$@"
}

arxiv_id_of() {
  local id=$1
  case $id in
    [Aa][Rr][Xx][Ii][Vv]:*) id=${id#*:} ;;
  esac
  if [[ $id =~ $ARXIV_ID_PATTERN ]]; then
    echo "$id"
  else
    return 1
  fi
}

arxiv_id_of_url() {
  local path
  if [[ ! $1 =~ $ARXIV_URL_PATTERN ]]; then
    return 1
  fi
  path=${BASH_REMATCH[3]}
  # Escape ? in parameter expansion
  path=${path%%#*}
  path=${path%%\?*}
  path=${path%.pdf}
  if [[ $path =~ $ARXIV_ID_PATTERN ]]; then
    echo "$path"
  else
    return 1
  fi
}

fetch() {
  local url=$1
  local file=$2
  local hop=0
  local pin
  local report
  local http_code
  local location
  local status
  while true; do
    # Guard output pins curl's connection
    if ! pin=$(node "$SCRIPTS/fetch-guard.ts" url "$url" 2>&1); then
      fetch_error=$pin
      if (( hop > 0 )); then
        fetch_error="redirect to $url: $pin"
      fi
      return 1
    fi
    local options=(-s --globoff -m "$CURL_TIMEOUT_SECONDS" --max-filesize "$MAX_DOWNLOAD_BYTES" --proto "=http,https" -A "$USER_AGENT" -o "$file")
    if [[ -n $pin ]]; then
      options+=(--connect-to "$pin")
    fi
    status=0
    report=$(curl "${options[@]}" -w '%{http_code}\n%{content_type}\n%{redirect_url}\n%{errormsg}' -- "$url") \
      || status=$?
    http_code=$(sed -n 1p <<< "$report")
    content_type=$(sed -n 2p <<< "$report")
    location=$(sed -n 3p <<< "$report")
    if (( status == CURL_TOO_LARGE )); then
      fetch_error="larger than $((MAX_DOWNLOAD_BYTES / 1024 / 1024)) MB"
      return 1
    fi
    if (( status != 0 )); then
      fetch_error=$(sed -n 4p <<< "$report")
      if [[ -z $fetch_error ]]; then
        fetch_error="curl exit code $status"
      fi
      return 1
    fi
    if (( http_code < 300 || http_code >= 400 )) || [[ -z $location ]]; then
      break
    fi
    if [[ $location != http://* && $location != https://* ]]; then
      fetch_error="redirect to $location, which is not an http or https address"
      return 1
    fi
    hop=$((hop + 1))
    if (( hop > MAX_REDIRECTS )); then
      fetch_error="too many redirects (more than $MAX_REDIRECTS)"
      return 1
    fi
    url=$location
  done
  # curl succeeds on error statuses
  if (( http_code >= 400 )); then
    fetch_error="HTTP $http_code"
    return 1
  fi
}

is_pdf() {
  [[ $(head -c 5 -- "$1") == '%PDF-' ]]
}

charset_of() {
  local header=$1
  local page=$2
  local header_pattern='charset="?([a-z0-9._:-]+)'
  local meta_pattern="<meta[^>]*charset=[\"']?([a-z0-9._:-]+)"
  local lower_header
  local lower_page
  # Bytes, not UTF-8, for tr
  local LC_ALL=C
  lower_header=$(printf '%s' "$header" | LC_ALL=C tr '[:upper:]' '[:lower:]')
  if [[ $lower_header =~ $header_pattern ]]; then
    echo "${BASH_REMATCH[1]}"
    return
  fi
  lower_page=$(LC_ALL=C tr '[:upper:]' '[:lower:]' < "$page")
  if [[ $lower_page =~ $meta_pattern ]]; then
    echo "${BASH_REMATCH[1]}"
    return
  fi
  echo 'UTF-8'
}

is_challenge_page() {
  local text_file=$1
  local characters
  # Count characters, not bytes
  characters=$(LC_ALL=en_US.UTF-8 wc -m < "$text_file")
  if (( characters >= CHALLENGE_MAX_CHARACTERS )); then
    return 1
  fi
  grep -q -i -F \
    -e 'enable javascript and cookies' \
    -e 'just a moment...' \
    -e 'checking your browser' \
    -e 'attention required!' \
    -e 'please enable cookies' \
    -e 'verify you are human' \
    -- "$text_file"
}

html_to_text() {
  local page=$1
  local charset=$2
  local txt=$3
  if [[ $(uname -s) == Darwin ]]; then
    # -noload blocks page fetches
    textutil -noload -format html -inputencoding "$charset" -convert txt -stdout "$page" > "$txt"
  else
    # Stdin avoids address parsing
    local status=0
    run_limited w3m -dump -T text/html -I "$charset" -O UTF-8 -cols 1024 < "$page" > "$txt" || status=$?
    if (( status == TIMED_OUT )); then
      rm -f -- "$txt"
      fail "w3m ran more than $CONVERTER_TIMEOUT_SECONDS seconds on the page"
    elif (( status != 0 )); then
      fail "w3m could not read the page"
    fi
  fi
}

full_text() {
  local item=$1
  local out_dir=$2
  local url=''
  local arxiv_id=''
  local name
  local txt
  local pdf
  local charset

  if [[ $item == url:* ]]; then
    url=${item#url:}
  elif [[ $item == doi:* ]]; then
    url="$DOI_BASE/${item#doi:}"
  elif arxiv_id=$(arxiv_id_of_url "$item"); then
    url="$ARXIV_PDF_BASE/$arxiv_id"
  elif [[ $item == http://* || $item == https://* ]]; then
    url=$item
  elif arxiv_id=$(arxiv_id_of "$item"); then
    url="$ARXIV_PDF_BASE/$arxiv_id"
  fi
  # Refuse every non-http scheme
  if [[ $url != http://* && $url != https://* ]]; then
    fail "\"$item\" is not an arXiv id, URL, doi: or url:"
  fi

  # Output folder must be temporary
  if ! out_dir=$(node "$SCRIPTS/fetch-guard.ts" folder "$out_dir" 2>&1); then
    fail "$out_dir"
  fi
  # -- guards against leading hyphens
  mkdir -p -- "$out_dir"
  name=$(printf '%s' "$item" | tr -c 'A-Za-z0-9._-' '_' | cut -c1-80)
  txt="$out_dir/$name.txt"
  pdf="$out_dir/$name.pdf"

  download="$out_dir/$name.download"
  if ! fetch "$url" "$download"; then
    fail "could not fetch $url: $fetch_error"
  fi

  # arXiv serves only PDFs
  if [[ -n $arxiv_id ]]; then
    if ! is_pdf "$download"; then
      fail "arXiv gave something that isn't a PDF for $arxiv_id: $url"
    fi
  fi

  if is_pdf "$download" || [[ $content_type == application/pdf* ]]; then
    # Plain mode keeps column order
    local status=0
    run_limited pdftotext "$download" "$txt" || status=$?
    if (( status == TIMED_OUT )); then
      rm -f -- "$txt"
      fail "pdftotext ran more than $CONVERTER_TIMEOUT_SECONDS seconds on the PDF for $item"
    elif (( status != 0 )); then
      fail "could not read the PDF for $item"
    fi
    mv -- "$download" "$pdf"
  else
    charset=$(charset_of "$content_type" "$download")
    html_to_text "$download" "$charset" "$txt"
    rm -f -- "$download"
    if is_challenge_page "$txt"; then
      rm -f -- "$txt"
      fail "$url answered with a page that asks for JavaScript or cookies, not the article"
    fi
  fi
  echo "$txt"
}

if (( $# == 0 )); then
  fail 'usage: scripts/scout/web/fulltext.sh <item> [output-dir]'
else
  full_text "$1" "${2:-${LIMINAL_TMP:-${TMPDIR:-/tmp}/liminal-fulltext}}"
fi
