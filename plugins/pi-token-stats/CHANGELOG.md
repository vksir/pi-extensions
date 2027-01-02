## [0.2.0]

### Added

- Standard usage dashboard: KPI cards (total input, total output, cache hit rate, total cost, request count), stacked daily chart with axes and legend, and a model table with share bars, cache hit and requests. All texts in English and Simplified Chinese (`zh-Hans`).
- Custom usage date range (`YYYY-MM-DD`, inclusive) alongside 7d / 30d / all presets, with validation errors.
- Custom rate window input (e.g. `30m`, `1h30m`, `3d`) alongside 1h / 3h / 7d / all presets.
- Coding rail button and Home tile use localized "Token usage" / "Token 用量".

### Changed

- `TokenStatsQuery` (version 2) and the local database contract (version 2) return the selected range, request counts and model request counts; existing stored SQLite schema is unchanged.
- The coding rail shortcut now reads "Token usage" (English) / "Token 用量" (Chinese).

## [0.1.0]

### Added

- First version: records model response usage into the shared `pi-token-stats` SQLite database and shows usage and rate reports in the Token stats page app.
- Session composer footer shows the session's latest output rate from the shared database.
- Coding rail header shortcut opens the Token stats app.
