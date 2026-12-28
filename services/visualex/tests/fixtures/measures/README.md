Synthetic pages of garanteprivacy.it and consob.it, written by hand on 12 December 2026 after the
markup of the real ones (design `docs/superpowers/specs/2026-12-12-authorities-soft-law-design.md`
§1): the same elements, classes and oddities (the portal's links above a measure, a register line
broken by a `<br>`, non-breaking spaces, a list, a table, a footnote, a comment, a script), with
invented text. No real measure is here: the authorities' pages name the persons they concern.

`frozen_projections.json` holds, per page, the SHA-256 and the length of the projection of the text
the reader serves (root rule 23), never the text. It is not re-recorded to make a test pass.

Real pages, for the `_local` twin of the frozen test and for a reader's re-check, go in `private/`,
which git ignores.

`garante_shapes.html` is no page of the site's: it holds every kind of block and of character the text rule knows,
each amid plain words, so that a change of the rule is seen where the real pages are not (CI). Nothing is added to it: a
new shape is a new page.
