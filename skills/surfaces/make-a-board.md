## Make a board

A whiteboard is a desktop to place things: cards, images, pages, short notes. You say what belongs together, in what order, what matters most and what is linked; the board computes every size and position. Never work out coordinates.

**Is a board right?** Yes to think together, map, compare or gather pieces people will move or open. No for many records of one kind (a View), mostly text (a Document), or live numbers.

1. **Say the message.** One sentence a stranger repeats after ten seconds. At most one piece carries it: `main: true` makes it larger and first, unless arrows give the order.
2. **Pick the shape.** A process: one section, 4 to 7 steps, an `arrow` from each to the next. Brainstorm: a section for the question, then one per group of notes. Plan: sections now, next, later. Compare: one section each, the same kinds of piece in each. A system: a figure made as a page or an image, its sources in a section beside it.
3. **Read before you write.** `synap_read_board`, following `nextOffset`. On an existing board use only `synap_place_on_board`: `synap_update_view_content` replaces everything, a person's notes included. Never move, recolour or remove what a person made or kept.
4. **Give the structure in one call.** 2 to 6 `section`s in reading order, titled in five words or fewer, at most 12 pieces in each. Every piece names its section with `parent`: `ref:<key>` of a section in the call, or the id of one already on the board, which then grows. The order you give is the order people read. Do not nest sections: a section goes on the board, never in another one. A text or an HTML strip used as a title holds nothing.

   ```json
   {
     "resources": [
       { "kind": "section", "ref": "why", "title": "Why now" },
       {
         "kind": "note",
         "text": "Renewals start in March",
         "parent": "ref:why",
         "main": true
       },
       { "kind": "entity", "entityId": "<id>", "parent": "ref:why" },
       { "kind": "section", "ref": "how", "title": "How it goes" },
       {
         "kind": "entity",
         "entityId": "<id>",
         "parent": "ref:how",
         "ref": "draft"
       },
       {
         "kind": "entity",
         "entityId": "<id>",
         "parent": "ref:how",
         "ref": "send"
       },
       { "kind": "arrow", "from": "ref:draft", "to": "ref:send" }
     ]
   }
   ```

   Leave `columns` out unless the number of columns means something (three options side by side).

5. **Place the thing itself, never a copy of it.** A record is its live card, a stored page (`document`) is a picture of the page that opens it, an image shows whole, a document shows its text. A view draws when it is a list, grid, gallery, kanban or pipeline; any other type shows a tile that opens it. A page is a door, not a live frame: say so, and never stand in a hand-made picture for it, which goes stale and has one theme. Seven or more records of one kind: one list view.
6. **Tidy what is there with `arrange`.** `{ "section": "<id or ref:key>", "pieces": ["<shape id>", …] }` puts pieces in a section, in that order, and lays it out again; without `pieces` it only lays it out again. New sections and `arrange` go in the same call.
7. **Arrows:** at most eight, each bound at both ends, linking neighbours. More: make a figure.
8. **Colour has one meaning,** written on the board: at most three plus neutral.
9. **Read the reply and fix it, two rounds at most.** `layout` names what is cut, crossed, covered or too small, and how to fix it; `boxes` says where each piece is; `warnings` says what the check cannot, such as a section that had to grow over another piece. Pieces you placed and the person has not kept, moved or changed, you correct at once; anything else is a proposal. `update` with x and y is for nudging one piece. After two rounds, hand it over and say what remains.
10. **Say what you did not see.** The check measures boxes, not the picture: if you have not looked at the board, say "not looked at".
