# Get started

User guides at plenum.sh/guides/, titled **Get started** everywhere a reader sees them (header item, page titles, left nav). The URL stays `/guides/`. The blog (`site/blog/`) is for dated engineering articles. Get started pages are for the current version and get updated when the product changes.

## Pages

| Slug | Page |
| --- | --- |
| *(index)* | Introduction — a short article that links into each page in order |
| `git` | Plenum as your git client |
| `lanes` | Lanes |
| `stacks` | Multi-service stacks |
| `agents` | Agents |
| `testing` | Local testing and secrets |

Each lives at `site/guides/<slug>/index.html`, with its media next to it. The index is not a list of articles: it's the Introduction, one short section per page with a `p.go` arrow link into it. When you add a page, add a section to the Introduction, add it to every page's left nav, and fix the prev/next pager on its neighbours. Site headers (landing, blog, guides) include a **Get started** item pointing at `/guides/`.

## Writing

- Reader: a developer or team lead deciding how far to let agents in. Plain, direct, second person.
- H1, then one line on why the feature matters. Then 3–5 sections.
- Section = short verb heading, 1–3 sentences, then one figure. If it needs more words, it needs another figure or another section.
- Settings paths as `<span class="path">Settings › Agents</span>`, keys as `<kbd>⌘K</kbd>`.
- Every claim has to hold on the version in the page meta. Check the code, not the README.
- Run the text through the `human-voice` skill.

## Layout

Prose measure is **640px** (`--measure` in `blog.css`, shared by Get started and the blog). `figure.media` has **no card chrome** (no border, no filled panel). Captions are plain text under the asset — never a bar drawn on the video. Diagrams float in the column the same way.

## Media

- **Loops of real actions**, at least one per page, recorded on the demo repo with the `plenum-guide-video` skill. MP4 (H.264), 8–15 s, no audio, under 4 MB, with a poster frame.
- **Animated diagrams** only for ideas a recording can't show (Lanes' port offsets). Inline `<svg class="diagram">` animated with CSS, colours from the site tokens. Prefer a recording.

Rules, enforced by `scripts/public-claims.test.mjs`:

- Every `<figure>` with a video, image or diagram has a `figcaption` that ends with `<span class="ver">Plenum x.y.z</span>`, no newer than `package.json`.
- Media files carry the same version in their name: `start-lane@0.5.9.mp4`, `start-lane@0.5.9.jpg`.
- Media files stay under 4 MB.
- Root-relative links on the site point at files that exist.

Loops use `data-autoplay`, not `autoplay`. `guides.js` starts them unless the reader prefers reduced motion, in which case they get controls. Always set `width`/`height` so the page doesn't jump while loading.

## Skeleton

Copy `<head>`, `<header>` and `<footer>` from `site/guides/index.html`. Title is `<Page> — Get started with Plenum`; description changes per page. The middle:

```html
<main class="wrap">
  <div class="layout guide-layout">
    <nav class="guide-nav" aria-label="Get started">
      <span class="nav-title">Get started</span>
      <a href="/guides/">Introduction</a>
      <a href="/guides/lanes/" aria-current="page">Lanes</a>
      <!-- one link per page, in reading order -->
    </nav>

    <article class="prose">
      <header class="title-block">
        <div class="meta-line"><span class="meta-rel">Plenum 0.5.9</span></div>
        <h1>Lanes</h1>
        <p class="subtitle">Run every branch at once, each in its own checkout with its own ports.</p>
      </header>

      <section class="sec" id="start-a-lane">
        <h2>Start a lane</h2>
        <p>One to three sentences.</p>
        <figure class="media">
          <video data-autoplay muted loop playsinline preload="metadata" width="1280" height="800"
                 poster="start-lane@0.5.9.jpg" src="start-lane@0.5.9.mp4"></video>
          <figcaption><span>Start runs the lane on its own ports.</span><span class="ver">Plenum 0.5.9</span></figcaption>
        </figure>
      </section>

      <section class="sec" id="ports">
        <h2>Every lane gets its own ports</h2>
        <p>One to three sentences.</p>
        <figure class="media">
          <svg class="diagram" viewBox="0 0 560 200" role="img" aria-label="Describe the diagram">…</svg>
          <figcaption><span>Lane 1 is 100 ports up from Protected.</span><span class="ver">Plenum 0.5.9</span></figcaption>
        </figure>
      </section>

      <nav class="pager" aria-label="More in Get started">
        <a class="prev" href="/guides/git/"><svg class="pager-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg><span><small>Previous</small><strong>Plenum as your git client</strong></span></a>
        <a class="next" href="/guides/stacks/"><span><small>Next</small><strong>Multi-service stacks</strong></span><svg class="pager-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg></a>
      </nav>
      <!-- on the last page, <span></span> in place of .next -->
    </article>

    <aside class="toc" aria-label="On this page">
      <span class="toc-title">On this page</span>
      <a href="#start-a-lane" class="active">Start a lane</a>
      <a href="#ports">Every lane gets its own ports</a>
    </aside>
  </div>
</main>
```

End the page with `<script src="/guides/guides.js?v=…" defer></script>` before `</body>`.

Security / trust copy for the landing page lives on the blog: `site/blog/stays-on-your-machine.html`.
