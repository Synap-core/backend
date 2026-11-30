## Libraries: find a library, read its card, search inside it

A **library** is a set of items of one kind (sounds, snippets, brand assets, design tokens), stored in one place, searched by one door and described by one card. It is **any entity wearing the `library` role**, never a new object: the Ocular sound library is a content-asset with the role. The person's **Personal library** (what they kept: links, files, pages) is a library too; its tables and tools keep their names (`organize_library`, the `library` block of `ask`).

**The role's fields** (on the facet): `itemKind` (the kind of the items: their fields are the values you filter on), `storage` (`pod`: every item is an entity `part_of` the library · `computer`: the files and their index stay on a computer · `provider`: an outside service), `location` (`devbox:/data/…`; empty for the pod), `engine` (`text` = the pod's own word and meaning search · `structured` = filters only · a recipe key), `searchVerb`, `filterFields`, `licence`, `licensee`, `restrictions`, `itemCount`, `indexedAt`, `cardBuiltAt`.

**Find one.** `find` with catalog `libraries` lists every library you can read, the Personal library among them: item kind, count, storage and the `door` that searches it. `ask` never searches inside libraries; when a hit is a library or one of its items, or the question names one, its `libraries` block points to it.

**Read the card before you search.** The card is the library entity's body (`get_entity`): what is in it (counts by value), the fields and how they spread, the gaps (thin values, searches that found nothing), what is loved or replaced, how to search it (three example calls), the licence and when it was last indexed. Answer "how many, what is missing, which door" from the card.

**Search inside it.** `search_library({library, query?, filters?, limit?})`: `library` is its id, or `"personal"` for the Personal library; `kind` instead of `library` searches every library of that item kind. `query` matches words and meaning; `filters` are the `get_entities` grammar on the item kind's fields (a wrong field is refused with `validFields`). Each row: `key`, `itemId` (a pod entity), `title`, `kind`, `values`, `why` (what matched), `score`, `location`, `licence`. A library stored on a computer or a provider answers `searched: false` and why, never an empty list.

**Make one.** Pick or define the item kind (its fields are the library's values), pick a host entity and `attach_facet` the `library` role with its storage and engine, then add items: `create_entity` or `store_file`, each linked `part_of` the library. Write the card as the host's body.

**Items outside the pod** become pod entities only when used or rated, never on indexing.
