## Make a board

A whiteboard is a desktop to place things: cards, images, pages, short notes. Make a complex figure as a page or an image first, then place it. Native shapes are only for titles, short notes, status chips and arrows.

**Is a board right?** Yes to think together, map, compare or gather pieces people will move or open. No for many records of one kind (a View), mostly text (a Document), or live numbers.

1. **Say the message.** One sentence a stranger repeats after ten seconds. One piece carries it, the focal point; everything else is smaller, around it.
2. **Pick a layout.** Explain a system: the figure in the centre, sources around it. A process: 4 to 7 steps, left to right. Brainstorm: the question on top, notes grouped below. Plan: columns now, next, later. Compare: equal columns, the recommended one marked. Boxes all alike are a list: change the layout.
3. **Read before you write.** `synap_read_board`, following `nextOffset`. On an existing board use only `synap_place_on_board`: `synap_update_view_content` replaces everything, a person's notes included. Never move, recolour or remove what a person made, kept or moved.
4. **Place the thing itself, never a copy of it.** A record is its live card, a stored page (`document`) is a picture of the page that opens it, an image shows whole, a document shows its text. A view draws when it is a list, grid, gallery, kanban or pipeline; any other type shows a tile that opens it. A page is a door, not a live frame: say so, and never stand in a hand-made picture for it, which goes stale and has one theme.
5. **Group, and let the pod do the sums.** Put pieces that belong together in a `section` with a real title (`options.frameId` places inside it): a text or an HTML strip used as a title holds nothing. Leave out `options.x`/`y` and every size: the pod spaces the pieces and gives each kind a readable size. A straight row, if you must place by hand: the same `y` for every piece.
6. **Design for the opening.** The board opens on its first section, else on all it holds. Keep what must be seen whole within about 1320 x 640. One large title, few sizes, labels of five words at most, text never under 12 px on screen.
7. **Colour has one meaning,** written on the board: at most three plus neutral. On native shapes `fill: "solid"` is a soft tint; never `"semi"`, which turns near black on a dark ground.
8. **Arrows:** at most eight, none crossing, each bound at both ends. More: make a figure.
9. **Read the reply's `layout` and fix it.** It names what covers what, what is cut, too small, or a title that holds nothing, and says how. Pieces you placed that the person has not kept, moved or changed, you correct at once; anything else is a proposal, and a piece they moved still waits for their yes. Read again until it is clean.
10. **Look before you hand it over,** dark and light: is the message clear in ten seconds, is anything cut, crossed or covered? If you cannot see it, say "not looked at" and ask the person.
