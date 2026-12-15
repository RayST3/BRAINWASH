"""Fetch and bundle GitHub repositories and web articles/blogs into Markdown for Savant."""

from __future__ import annotations

import ipaddress
import re
import socket
from html.parser import HTMLParser
from pathlib import PurePosixPath
from urllib.parse import urljoin, urlparse

import httpx

MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024
MAX_BUNDLE_CHARS = 320_000
MAX_FILE_CHARS = 36_000
MAX_REPO_FILES = 35

SKIP_DIRS = {
    ".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build",
    ".next", ".nuxt", "target", "vendor", "coverage", ".pytest_cache",
}
SKIP_FILES = {
    "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "uv.lock",
    "Cargo.lock", "poetry.lock", "composer.lock",
}
ALLOWED_CODE_EXTS = {
    ".md", ".mdx", ".txt", ".rst", ".py", ".js", ".jsx", ".ts", ".tsx",
    ".go", ".rs", ".java", ".kt", ".swift", ".c", ".cpp", ".h", ".hpp",
    ".cs", ".rb", ".php", ".sh", ".sql", ".yaml", ".yml", ".toml", ".json",
    ".css", ".html", ".svelte", ".vue",
}


def validate_public_url(url: str) -> str:
    cleaned = url.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or not parsed.hostname:
        raise ValueError("Please provide a valid http:// or https:// URL")
    host = parsed.hostname.lower()
    if host in {"localhost", "localhost.localdomain"} or host.endswith(".local"):
        raise ValueError("Localhost and local network URLs are not allowed")
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"Could not resolve host {host}") from exc
    if not infos:
        raise ValueError(f"Could not resolve host {host}")
    for info in infos:
        ip_str = info[4][0].split("%")[0]
        ip = ipaddress.ip_address(ip_str)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
            raise ValueError("Private or internal network addresses are not allowed")
    return cleaned


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", value.strip()).strip("-.")
    return slug[:64] or "source"


def parse_github_url(url: str) -> dict | None:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host not in {"github.com", "www.github.com"}:
        return None
    parts = [p for p in parsed.path.split("/") if p]
    if len(parts) < 2:
        raise ValueError("GitHub URL must include owner and repository (e.g. https://github.com/owner/repo)")
    owner = parts[0]
    repo = parts[1].removesuffix(".git")
    branch = None
    subpath = ""
    if len(parts) >= 4 and parts[2] in {"tree", "blob"}:
        branch = parts[3]
        subpath = "/".join(parts[4:])
    return {"owner": owner, "repo": repo, "branch": branch, "subpath": subpath}


def _score_repo_path(path: str, terms: list[str], subpath: str = "") -> tuple[int, int, str]:
    posix = PurePosixPath(path)
    name_lower = posix.name.lower()
    path_lower = path.lower()
    score = 0
    if subpath and path_lower.startswith(subpath.lower()):
        score += 40
    if name_lower.startswith("readme"):
        score += 100
    elif name_lower in {"pyproject.toml", "package.json", "cargo.toml", "go.mod"}:
        score += 65
    elif posix.suffix.lower() in {".md", ".mdx", ".rst"}:
        score += 35
    elif "src/" in path_lower or "app/" in path_lower or "backend/" in path_lower or "lib/" in path_lower:
        score += 20
    for term in terms:
        if term in path_lower:
            score += 55
    return (-score, len(posix.parts), path)


def _should_include_path(path: str) -> bool:
    posix = PurePosixPath(path)
    if any(part in SKIP_DIRS or part.startswith(".") for part in posix.parts[:-1]):
        return False
    if posix.name in SKIP_FILES or posix.name.endswith(".min.js") or posix.name.endswith(".min.css"):
        return False
    ext = posix.suffix.lower()
    if ext not in ALLOWED_CODE_EXTS and posix.name.lower() not in {"dockerfile", "makefile", "readme"}:
        return False
    return True


def _fetch_github_repo(client: httpx.Client, info: dict, search_query: str) -> tuple[str, bytes]:
    owner, repo = info["owner"], info["repo"]
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "SavantDocAnimator/1.0"}

    meta_resp = client.get(f"https://api.github.com/repos/{owner}/{repo}", headers=headers)
    if meta_resp.status_code == 404:
        raise ValueError(f"GitHub repository {owner}/{repo} was not found or is private")
    if meta_resp.status_code == 403:
        raise ValueError("GitHub API rate limit reached; try again shortly")
    meta_resp.raise_for_status()
    meta = meta_resp.json()

    branch = info["branch"] or meta.get("default_branch") or "main"
    tree_resp = client.get(
        f"https://api.github.com/repos/{owner}/{repo}/git/trees/{branch}?recursive=1",
        headers=headers,
    )
    tree_resp.raise_for_status()
    tree_data = tree_resp.json()
    blobs = [
        item for item in tree_data.get("tree", [])
        if item.get("type") == "blob" and item.get("size", 0) <= 250_000 and _should_include_path(item["path"])
    ]

    terms = [t for t in re.split(r"\W+", search_query.lower()) if len(t) >= 2]
    blobs.sort(key=lambda item: _score_repo_path(item["path"], terms, info["subpath"]))
    selected = blobs[:MAX_REPO_FILES]

    lines = [
        f"# GitHub Repository: {owner}/{repo}",
        "",
        f"- **URL:** https://github.com/{owner}/{repo}",
        f"- **Branch:** `{branch}`",
        f"- **Primary language:** {meta.get('language') or 'Mixed'}",
        f"- **Stars:** {meta.get('stargazers_count', 0)}",
    ]
    if meta.get("description"):
        lines.append(f"- **Description:** {meta['description']}")
    if search_query.strip():
        lines.append(f"- **Search filter:** `{search_query.strip()}`")
    lines.extend(["", "## Repository File Structure", ""])
    for item in blobs[:120]:
        lines.append(f"- `{item['path']}`")
    lines.append("")

    total_chars = sum(len(line) + 1 for line in lines)
    for item in selected:
        if total_chars >= MAX_BUNDLE_CHARS:
            break
        path = item["path"]
        raw_url = f"https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{path}"
        resp = client.get(raw_url, headers={"User-Agent": "SavantDocAnimator/1.0"})
        if resp.status_code != 200:
            continue
        content = resp.text[:MAX_FILE_CHARS]
        if "\x00" in content:
            continue
        ext = PurePosixPath(path).suffix.lstrip(".") or "text"
        section = f"## File: {path}\n\n```{ext}\n{content}\n```\n"
        if total_chars + len(section) > MAX_BUNDLE_CHARS:
            remaining = MAX_BUNDLE_CHARS - total_chars
            if remaining > 400:
                section = section[:remaining] + "\n```\n"
                lines.append(section)
            break
        lines.append(section)
        total_chars += len(section)

    filename = f"{_slugify(owner)}-{_slugify(repo)}.md"
    return filename, "\n".join(lines).encode("utf-8")


class _ArticleExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.skip_depth = 0
        self.in_title = False
        self.in_pre = False
        self.heading_level = 0
        self.title = ""
        self.description = ""
        self.blocks: list[str] = []
        self.current: list[str] = []

    def _flush(self, prefix: str = "", suffix: str = "") -> None:
        text = "".join(self.current).strip()
        self.current.clear()
        if not text:
            return
        if not self.in_pre:
            text = re.sub(r"\s+", " ", text)
        self.blocks.append(f"{prefix}{text}{suffix}")

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        attr_map = dict(attrs)
        if tag in {"script", "style", "noscript", "svg", "nav", "footer"}:
            self.skip_depth += 1
            return
        if self.skip_depth:
            return
        if tag == "title":
            self.in_title = True
        elif tag == "meta" and (attr_map.get("name") or "").lower() == "description":
            if attr_map.get("content") and not self.description:
                self.description = attr_map["content"].strip()
        elif tag in {"h1", "h2", "h3", "h4"}:
            self._flush()
            self.heading_level = int(tag[1])
        elif tag == "pre":
            self._flush()
            self.in_pre = True
        elif tag == "li":
            self._flush()
            self.current.append("- ")
        elif tag == "br":
            self.current.append("\n")

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag in {"script", "style", "noscript", "svg", "nav", "footer"}:
            self.skip_depth = max(0, self.skip_depth - 1)
            return
        if self.skip_depth:
            return
        if tag == "title":
            self.in_title = False
        elif tag in {"h1", "h2", "h3", "h4"} and self.heading_level:
            prefix = "#" * self.heading_level + " "
            self.heading_level = 0
            self._flush(prefix=prefix)
        elif tag == "pre":
            self._flush(prefix="```\n", suffix="\n```")
            self.in_pre = False
        elif tag in {"p", "li", "blockquote", "article", "section", "tr"}:
            self._flush()

    def handle_data(self, data: str) -> None:
        if self.skip_depth:
            return
        if self.in_title:
            self.title += data
        else:
            self.current.append(data)


def _fetch_webpage(client: httpx.Client, url: str, search_query: str) -> tuple[str, bytes]:
    resp = client.get(url, headers={"User-Agent": "SavantDocAnimator/1.0"}, follow_redirects=True)
    validate_public_url(str(resp.url))
    resp.raise_for_status()
    if len(resp.content) > MAX_DOWNLOAD_BYTES:
        raise ValueError("Web page exceeds the 8 MiB download limit")

    ctype = (resp.headers.get("content-type") or "").lower()
    if "text/plain" in ctype or "text/markdown" in ctype or url.lower().endswith((".md", ".txt")):
        text = resp.text[:MAX_BUNDLE_CHARS]
        name = _slugify(PurePosixPath(urlparse(str(resp.url)).path).name or urlparse(url).hostname or "article")
        if not name.endswith((".md", ".txt")):
            name += ".md"
        return name, text.encode("utf-8")

    extractor = _ArticleExtractor()
    extractor.feed(resp.text)
    extractor._flush()

    title = re.sub(r"\s+", " ", extractor.title).strip() or urlparse(url).hostname or "Web Article"
    blocks = extractor.blocks
    if search_query.strip():
        terms = [t for t in re.split(r"\W+", search_query.lower()) if len(t) >= 2]
        if terms:
            prioritized = [b for b in blocks if any(t in b.lower() for t in terms)]
            others = [b for b in blocks if b not in prioritized]
            blocks = prioritized + others

    lines = [f"# {title}", "", f"- **Source URL:** {resp.url}"]
    if extractor.description:
        lines.append(f"- **Summary:** {extractor.description}")
    if search_query.strip():
        lines.append(f"- **Focus query:** `{search_query.strip()}`")
    lines.append("")

    total = sum(len(l) + 1 for l in lines)
    for block in blocks:
        if total + len(block) + 2 > MAX_BUNDLE_CHARS:
            break
        lines.append(block)
        lines.append("")
        total += len(block) + 2

    if len(lines) <= 6:
        raise ValueError("Could not extract readable text from that URL")

    slug = _slugify(f"{urlparse(url).hostname or 'web'}-{title[:32]}")
    return f"{slug}.md", "\n".join(lines).encode("utf-8")


def ingest_url(url: str, search_query: str = "") -> tuple[str, bytes]:
    clean_url = validate_public_url(url)
    gh = parse_github_url(clean_url)
    with httpx.Client(timeout=20.0) as client:
        if gh is not None:
            return _fetch_github_repo(client, gh, search_query)
        return _fetch_webpage(client, clean_url, search_query)
