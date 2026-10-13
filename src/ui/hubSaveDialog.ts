import { registerModal } from "./modal";
import {
  hubIdentity,
  hubVocabularies,
  saveToHub,
  signInToHub,
  updateMyDesign,
  type HubVocabularies,
  type OwnedHubDesign,
} from "../io/rcamhub";
import type { RcamFile } from "../io/fileio";
import { hubSignInAvailableHere } from "../io/hubAuth";
import { signInFailureMessage } from "./hubSignInMessages";
import { t } from "../i18n";

/**
 * Save the open design to a rcamhub account.
 *
 * Everything the hub needs is asked for here, but the hub decides: the document
 * is validated and the thumbnail rendered on its side, so this dialog cannot
 * put anything into the gallery that the hub would not accept from its own
 * publish form.
 *
 * Saves as a DRAFT unless the box is ticked. Reaching for Save inside an editor
 * is not obviously a decision to publish something publicly under a licence, and
 * the difference deserves a deliberate click rather than a default.
 */
export interface HubSaveDialogOptions {
  file: RcamFile;
  suggestedTitle: string;
  /** `username/slug` this document was opened from, when it came from the hub. */
  remixOf?: string | null;
  /**
   * The hub design of yours the open document is, when it is one. Saving then
   * offers to write a NEW VERSION of it instead of making a duplicate; "save as
   * a new design" stays one click away.
   */
  owned?: OwnedHubDesign | null;
  /** Called when a NEW design was created, with where it landed. */
  onSaved?: (info: { title: string; username: string; slug: string; published: boolean }) => void;
  /** Called when a new version of `owned` was saved, with it as it now stands. */
  onUpdated?: (design: OwnedHubDesign) => void;
}

export function showHubSaveDialog(opts: HubSaveDialogOptions): void {
  const backdrop = document.createElement("div");
  backdrop.className = "welcome-backdrop";
  backdrop.style.zIndex = "9999";
  let unregister: () => void = () => {};
  const close = () => {
    unregister();
    backdrop.remove();
  };

  const card = document.createElement("div");
  card.className = "feedback-dialog";

  const closeBtn = document.createElement("button");
  closeBtn.className = "about-close";
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => close());

  const title = document.createElement("h2");
  title.className = "feedback-title";
  title.textContent = t("hub.title");

  const status = document.createElement("p");
  status.className = "feedback-label";
  status.textContent = t("hub.checking");

  card.appendChild(closeBtn);
  card.appendChild(title);
  card.appendChild(status);
  backdrop.appendChild(card);

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);

  void (async () => {
    // Both at once: neither depends on the other, and the dialog is useless
    // until both have answered.
    // Updating a design of yours is not a remix of it: asking about the parent
    // would also end the dialog on "does not permit derivatives" for your own
    // work. The create form it can fall back to is for your own work too.
    const [identity, vocab] = await Promise.all([
      hubIdentity(),
      hubVocabularies(opts.owned ? null : opts.remixOf),
    ]);

    if (!vocab) {
      status.textContent = t("hub.unreachable");
      return;
    }

    // A licence that forbids derivatives ends the conversation, and it ends it
    // before asking anyone to sign in or fill anything in. The hub's own remix
    // page says the same thing: only the author can grant this, and no amount of
    // form-filling here changes that.
    if (vocab.remixOf && !vocab.remixOf.remixable) {
      status.textContent = t("hub.notRemixable", {
        title: vocab.remixOf.title,
        license: vocab.remixOf.license,
      });
      return;
    }

    if (!identity) {
      status.remove();
      showSignedOut(card, close, opts, vocab);
      return;
    }

    status.remove();
    const who = identity.displayName ?? identity.username ?? "your account";
    // Only for the account that owns it: signed in as someone else, saving over
    // another person's design is exactly what the hub would refuse, so the form
    // for a new one is the right thing to show.
    if (opts.owned && identity.username && identity.username === opts.owned.username) {
      buildUpdateForm(card, close, opts, who, vocab, opts.owned);
      return;
    }
    buildForm(card, close, opts, who, vocab);
  })();
}

/**
 * The signed-out state: sign in here, then carry straight on to the form.
 *
 * It used to be a link that opened the hub in another tab and asked the person
 * to come back and try again — which meant leaving the app, losing the dialog,
 * and remembering what they had been doing. Signing in is not a different task
 * from saving; it is a step in it, and it belongs in the same window.
 *
 * The plain link survives as the fallback for a blocked popup, which is the one
 * case where the old flow is the only flow available.
 */
function showSignedOut(
  card: HTMLElement,
  close: () => void,
  opts: HubSaveDialogOptions,
  vocab: HubVocabularies,
): void {
  const block = document.createElement("div");

  const p = document.createElement("p");
  p.className = "feedback-label";
  p.textContent = t("hub.signedOutDesc");

  const signIn = document.createElement("button");
  signIn.className = "feedback-btn-send";
  signIn.textContent = t("hub.signIn");
  signIn.style.display = "inline-block";
  signIn.style.marginTop = "10px";

  const note = document.createElement("p");
  note.className = "feedback-label";
  note.style.display = "none";

  // Say so now, not after a window opens on a bare error page: on an address that is not
  // registered with the hub's OAuth client (a *.vercel.app deployment, a preview) the
  // sign-in popup can only end in Supabase's "invalid redirect_uri".
  const unavailable = !hubSignInAvailableHere();
  if (unavailable) {
    signIn.disabled = true;
    note.style.display = "";
    note.textContent = t("hub.signInUnavailableHere", { host: location.host });
  }

  signIn.addEventListener("click", () => {
    signIn.disabled = true;
    signIn.textContent = t("hub.waitingSignIn");
    note.style.display = "";
    note.textContent = t("hub.windowOpened");

    // Not awaited before window.open: see signInToHub().
    void (async () => {
      const result = await signInToHub();

      if (result.ok) {
        block.remove();
        buildForm(
          card,
          close,
          opts,
          result.identity.displayName ?? result.identity.username ?? "your account",
          vocab,
        );
        return;
      }

      signIn.textContent = t("hub.signIn");

      // Not reachable through the disabled button; here so a result that arrives by any other
      // route still ends on the same plain sentence.
      if (result.reason === "unregistered-origin") {
        signIn.disabled = true;
        note.textContent = t("hub.signInUnavailableHere", { host: location.host });
        return;
      }
      signIn.disabled = false;
      note.textContent = signInFailureMessage(result);
    })();
  });

  block.append(p, signIn, note);
  card.appendChild(block);
}

/**
 * Replace the form with the link rather than closing: the URL is the useful
 * part, and closing a dialog the moment it succeeds hides it.
 */
function showDone(card: HTMLElement, close: () => void, heading: string, url: string): void {
  card.replaceChildren();
  const done = document.createElement("h2");
  done.className = "feedback-title";
  done.textContent = heading;
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener";
  link.className = "feedback-btn-send";
  link.textContent = t("hub.openOnHub");
  link.style.display = "inline-block";
  link.style.marginTop = "12px";
  const closeRow = document.createElement("div");
  closeRow.className = "feedback-actions";
  const ok = document.createElement("button");
  ok.className = "feedback-btn-cancel";
  ok.textContent = t("common.close");
  ok.addEventListener("click", () => close());
  closeRow.appendChild(ok);
  card.append(done, link, closeRow);
}

const STATUS_CHOICES = ["draft", "unlisted", "published"] as const;

function statusWord(status: string): string {
  if (status === "published") return t("hub.wordPublished");
  if (status === "unlisted") return t("hub.wordUnlisted");
  return t("hub.wordDraft");
}

function statusLabel(status: (typeof STATUS_CHOICES)[number]): string {
  if (status === "published") return t("hub.statusPublished");
  if (status === "unlisted") return t("hub.statusUnlisted");
  return t("hub.statusDraft");
}

/**
 * Saving over a design of yours as its next version.
 *
 * Deliberately small: the file goes up, and the only things asked are the ones
 * that belong to THIS save — who can see it, and a line for the history. Title,
 * category, licence and tags are edited on rcamhub, and the hub keeps them as
 * they are; the dialog says what it is about to do rather than letting a
 * published design be replaced by a click on a button that reads "Save".
 *
 * Never silent about a conflict: when a newer version exists nothing is
 * overwritten, the document stays open here, and the way out is to save it as a
 * new design.
 */
function buildUpdateForm(
  card: HTMLElement,
  close: () => void,
  opts: HubSaveDialogOptions,
  who: string,
  vocab: HubVocabularies,
  owned: OwnedHubDesign,
): void {
  const wrap = document.createElement("div");
  const next = owned.version + 1;

  const line = (text: string) => {
    const p = document.createElement("p");
    p.className = "feedback-label";
    p.textContent = text;
    return p;
  };
  const label = (text: string) => {
    const l = document.createElement("label");
    l.className = "feedback-label";
    l.textContent = text;
    return l;
  };

  const whoLine = line(t("hub.signedInAs", { who }));
  const note = line(
    t("hub.updateNote", { title: owned.title, status: statusWord(owned.status), next }),
  );

  const statusSelect = document.createElement("select");
  statusSelect.className = "feedback-select";
  for (const s of STATUS_CHOICES) {
    const o = document.createElement("option");
    o.value = s;
    o.textContent = statusLabel(s);
    statusSelect.appendChild(o);
  }
  statusSelect.value = (STATUS_CHOICES as readonly string[]).includes(owned.status)
    ? owned.status
    : "draft";

  // Said while "published" is the choice, not only when it started that way: the
  // moment it is public is the moment a new version reaches everyone.
  const publishedNote = line(t("hub.updatePublishedNote", { next }));
  const syncPublishedNote = () => {
    publishedNote.style.display = statusSelect.value === "published" ? "" : "none";
  };
  statusSelect.addEventListener("change", syncPublishedNote);
  syncPublishedNote();

  const changelog = document.createElement("input");
  changelog.className = "feedback-select";
  changelog.type = "text";
  changelog.maxLength = 300;
  changelog.placeholder = t("hub.changelogPlaceholder");

  const problem = line("");
  problem.style.display = "none";

  const actions = document.createElement("div");
  actions.className = "feedback-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.className = "feedback-btn-cancel";
  cancelBtn.textContent = t("common.cancel");
  cancelBtn.addEventListener("click", () => close());
  const saveBtn = document.createElement("button");
  saveBtn.className = "feedback-btn-send";
  saveBtn.textContent = t("hub.btnSaveVersion", { next });
  actions.append(cancelBtn, saveBtn);

  const asNew = document.createElement("button");
  asNew.className = "feedback-btn-cancel";
  asNew.textContent = t("hub.saveAsNew");
  asNew.style.marginTop = "10px";
  asNew.addEventListener("click", () => {
    wrap.remove();
    // The create form, for a design of your own: no lineage to record.
    buildForm(card, close, { ...opts, owned: null, remixOf: null }, who, vocab);
  });

  saveBtn.addEventListener("click", () => {
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    asNew.disabled = true;
    saveBtn.textContent = t("hub.saving");
    problem.style.display = "none";

    void (async () => {
      const result = await updateMyDesign({
        slug: owned.slug,
        file: opts.file,
        baseVersion: owned.version,
        status: statusSelect.value,
        changelog: changelog.value,
      });

      if (result.ok) {
        // `version` is null when the file WAS saved but the hub could not record it
        // as a new version (it retries first). Then the newest version that exists is
        // still the one this was based on — not "the next": guessing that would claim
        // a version the hub does not have, and the hub now refuses a save based on a
        // version it has not reached, so the following Save would fail for no reason.
        const saved: OwnedHubDesign = {
          ...owned,
          status: statusSelect.value,
          version: result.version ?? owned.version,
        };
        opts.onUpdated?.(saved);
        showDone(
          card,
          close,
          result.version === null
            ? t("hub.updatedNoVersion")
            : t("hub.updatedTitle", { n: result.version }),
          result.url,
        );
        return;
      }

      cancelBtn.disabled = false;
      asNew.disabled = false;
      saveBtn.textContent = t("hub.btnSaveVersion", { next });
      problem.style.display = "";
      // After a conflict or a vanished design, saving again would only fail the
      // same way, so the button stays off and "save as a new design" is the way on.
      if (result.kind === "conflict") {
        saveBtn.disabled = true;
        problem.textContent = t("hub.updateConflict");
      } else if (result.kind === "gone") {
        saveBtn.disabled = true;
        problem.textContent = t("hub.updateGone");
      } else if (result.kind === "signed-out") {
        saveBtn.disabled = false;
        problem.textContent = t("hub.sessionExpired");
      } else {
        saveBtn.disabled = false;
        problem.textContent = [result.error, ...(result.details ?? [])].join(" ");
      }
    })();
  });

  wrap.append(
    whoLine,
    note,
    label(t("hub.fieldVisibility")),
    statusSelect,
    publishedNote,
    label(t("hub.fieldChangelog")),
    changelog,
    problem,
    actions,
    asNew,
  );
  card.appendChild(wrap);
  changelog.focus();
}

function buildForm(
  card: HTMLElement,
  close: () => void,
  opts: HubSaveDialogOptions,
  who: string,
  vocab: HubVocabularies,
): void {
  const label = (text: string) => {
    const l = document.createElement("label");
    l.className = "feedback-label";
    l.textContent = text;
    return l;
  };

  const whoLine = document.createElement("p");
  whoLine.className = "feedback-label";
  whoLine.textContent = t("hub.signedInAs", { who });

  // What this was built from. Shown only when the hub confirmed the parent —
  // `opts.remixOf` says where the document came from, `vocab.remixOf` says the
  // hub agrees it can be derived from, and the second is the one to trust.
  const remixLine = document.createElement("p");
  remixLine.className = "feedback-label";
  if (vocab.remixOf) {
    remixLine.textContent = t("hub.remixNote", {
      title: vocab.remixOf.title,
      license: vocab.remixOf.license,
    });
  } else {
    remixLine.style.display = "none";
  }

  const titleInput = document.createElement("input");
  titleInput.className = "feedback-select";
  titleInput.type = "text";
  titleInput.maxLength = 120;
  titleInput.value = opts.suggestedTitle;

  const summaryInput = document.createElement("input");
  summaryInput.className = "feedback-select";
  summaryInput.type = "text";
  summaryInput.maxLength = 300;
  summaryInput.placeholder = t("hub.fieldSummaryPlaceholder");

  const catSelect = document.createElement("select");
  catSelect.className = "feedback-select";
  for (const c of vocab.categories) {
    const o = document.createElement("option");
    o.value = c.slug;
    o.textContent = c.label;
    catSelect.appendChild(o);
  }

  const licSelect = document.createElement("select");
  licSelect.className = "feedback-select";
  for (const l of vocab.licenses) {
    const o = document.createElement("option");
    o.value = l.id;
    o.textContent = l.commercial ? l.label : `${l.label} (non-commercial)`;
    licSelect.appendChild(o);
  }
  // CC BY is the hub's own default, and matching it keeps the two consistent.
  const ccBy = vocab.licenses.find((l) => l.id === "CC-BY-4.0");
  if (ccBy) licSelect.value = ccBy.id;

  const tagsInput = document.createElement("input");
  tagsInput.className = "feedback-select";
  tagsInput.type = "text";
  tagsInput.placeholder = t("hub.tagsPlaceholder");

  const publishRow = document.createElement("label");
  publishRow.className = "feedback-label";
  publishRow.style.display = "flex";
  publishRow.style.alignItems = "center";
  publishRow.style.gap = "8px";
  const publishBox = document.createElement("input");
  publishBox.type = "checkbox";
  publishRow.appendChild(publishBox);
  publishRow.appendChild(
    document.createTextNode(t("hub.publishCheckbox")),
  );

  const problem = document.createElement("p");
  problem.className = "feedback-label";
  problem.style.display = "none";

  const actions = document.createElement("div");
  actions.className = "feedback-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.className = "feedback-btn-cancel";
  cancelBtn.textContent = t("common.cancel");
  cancelBtn.addEventListener("click", () => close());
  const saveBtn = document.createElement("button");
  saveBtn.className = "feedback-btn-send";
  saveBtn.textContent = t("hub.btnSave");

  saveBtn.addEventListener("click", () => {
    const titleValue = titleInput.value.trim();
    if (!titleValue) {
      problem.style.display = "";
      problem.textContent = t("hub.titleRequired");
      titleInput.focus();
      return;
    }

    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    saveBtn.textContent = t("hub.saving");
    problem.style.display = "none";

    void (async () => {
      const result = await saveToHub({
        file: opts.file,
        // Only when the hub confirmed it: opts.remixOf alone would attribute a
        // design to a parent the hub may have since unpublished or relicensed.
        remixOf: vocab.remixOf ? opts.remixOf : null,
        title: titleValue,
        summary: summaryInput.value.trim(),
        category: catSelect.value,
        license: licSelect.value,
        tags: tagsInput.value
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        publish: publishBox.checked,
      });

      if (result.ok) {
        opts.onSaved?.({
          title: titleValue,
          username: result.username,
          slug: result.slug,
          published: publishBox.checked,
        });
        showDone(
          card,
          close,
          publishBox.checked ? t("hub.published") : t("hub.savedDraft"),
          result.url,
        );
        return;
      }

      saveBtn.disabled = false;
      cancelBtn.disabled = false;
      saveBtn.textContent = t("hub.btnSave");
      problem.style.display = "";
      problem.textContent =
        "signedOut" in result && result.signedOut
          ? t("hub.sessionExpired")
          : [result.error, ...(result.details ?? [])].join(" ");
    })();
  });

  actions.appendChild(cancelBtn);
  actions.appendChild(saveBtn);

  card.append(
    whoLine,
    remixLine,
    label(t("hub.fieldTitle")),
    titleInput,
    label(t("hub.fieldSummary")),
    summaryInput,
    label(t("hub.fieldCategory")),
    catSelect,
    label(t("hub.fieldLicense")),
    licSelect,
    label(t("hub.fieldTags")),
    tagsInput,
    publishRow,
    problem,
    actions,
  );

  // Synchronously — a deferred focus steals typed input (see ui/modal.ts).
  titleInput.focus();
  titleInput.select();
}
