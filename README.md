# World globe embed

A small 3D globe you can put in the wiki (a Quartz site) or any page with an `<iframe>`. It's a stripped-down web version of the globe viewer in [Fantasy-World-Visualizer](https://github.com/Flanz1/Fantasy-World-Visualizer): a static site on GitHub Pages at `editor.garmeley.com`.

- **Viewer:** `https://editor.garmeley.com/v/<slot>/`
- **Admin page:** `https://editor.garmeley.com/admin/`
- **Landing page:** `https://editor.garmeley.com/`: a live globe per slot, with *Open*, *Copy embed code* and *Browse the atlas*
- **Atlas:** `https://editor.garmeley.com/v/<slot>/atlas/`: a slot's maps by folder, with previews and embed codes

Old `https://flanz1.github.io/world-globe-embed/...` links still redirect here.

![The atlas of a slot: the folder list on the left, the maps of the chosen folder as previews](docs/img/atlas.png)

Base maps and settings live in this repo. Anyone with write access can change an embed's base map, with no code or local setup.

## Documentation

- **[User manual](docs/manual.md)**: embedding, maps, pins, routes, timeline, base maps and slot settings.
- **[Setup](docs/setup.md)**: one-time setup for the repo owner, and GitHub Pages limits.
- **[Development](docs/development.md)**: local commands, repo layout, how a page loads, developer docs.
- **[Architecture diagrams](docs/architecture/README.md)**: what runs where and how data flows.

## License

MIT. The globe and grid code is ported from Fantasy-World-Visualizer (MIT).
