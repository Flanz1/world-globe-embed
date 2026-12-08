# World globe embed

A lightweight 3D globe for embedding in an Obsidian Publish site (or any page) with an `<iframe>`. It's a stripped-down web port of the globe viewer from [Fantasy-World-Visualizer](https://github.com/Flanz1/Fantasy-World-Visualizer). It's fully static and hosted on GitHub Pages at `editor.garmeley.com`.

- **Viewer:** `https://editor.garmeley.com/v/<slot>/`
- **Admin page:** `https://editor.garmeley.com/admin/`
- **Landing page:** `https://editor.garmeley.com/`: one card per slot with a live globe, *Open*, *Copy embed code* and *Browse the atlas*
- **Atlas:** `https://editor.garmeley.com/v/<slot>/atlas/`: every map of a slot by folder, with a preview of each, a live view on request and its embed code

Old `https://flanz1.github.io/world-globe-embed/...` links still work: GitHub Pages redirects them to the same path on `editor.garmeley.com`.

![The atlas of a slot: the folder list on the left, the maps of the chosen folder as previews](docs/img/atlas.png)

Base maps and settings live in this repo. Anyone with write access can change which base map an embed shows, without writing code and without a local setup.

## Documentation

- **[User manual](docs/manual.md)**: embedding in Obsidian Publish, the Maps list and the map editor, pins, routes, dates and the timeline, changing the base map, slot settings, very large base maps.
- **[Setup](docs/setup.md)**: one-time setup for the repository owner (admin access, the admin API, the site address) and GitHub Pages limits.
- **[Development](docs/development.md)**: local commands, the repository layout, how a page loads, and links to the developer docs.
- **[Architecture diagrams](docs/architecture/README.md)**: what runs where, the embed contract with fantasy-timeline, folder rules, data flows, sign-in, save, the editor.

## License

MIT. The globe and grid code is ported from Fantasy-World-Visualizer (MIT).
