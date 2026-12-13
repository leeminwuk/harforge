# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-14

### Added
- `harforge sanitize`: Offline HAR scrubber for sensitive headers, cookies, JWTs, API keys, and PII, with static asset filtering and size-reduction report.
- `harforge generate`: Safe-by-default code & spec generators for MSW v2 (`msw`), Playwright (`playwright`), TypeScript interfaces (`types`), and OpenAPI 3.1.0 (`openapi`).
- `harforge summarize`: Token-efficient Markdown API summary tailored for AI coding agents (Codex, Claude Code, Cursor) and bug reports.
- `harforge inspect`: Terminal overview of captured hosts, endpoints, status codes, and detected sensitive data.
- Programmatic ESM + TypeScript API with zero runtime dependencies.
