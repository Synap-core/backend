/**
 * The host offers "Ask for a change…" beside Approve and Reject (the Requests
 * page's drawer, founder design C, 30 Dec 2026); the decision bar draws it.
 *
 * It is a rejection with the person's words (`proposals.reject`'s reason): the
 * pod has no "undecided, please redo", so the request closes, whoever asked
 * reads what should differ, and may ask again.
 */

import { createContext } from "react";

export const OffersAskChange = createContext(false);
