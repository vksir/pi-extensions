## [0.1.0]

### Added

- First version: automatic session titles from an LLM. A session still named from its first message (Pi Roam's built-in `nameFromFirstMessage` naming) is renamed to a short model-generated title on its worker, once; chosen names are never replaced. Plugin settings kind `vksir.title.settings` (seeded in Pi, shown on its Settings face) with the `enabled` switch (on by default) and the `model` choice (`No model`: follow the session's own model).
