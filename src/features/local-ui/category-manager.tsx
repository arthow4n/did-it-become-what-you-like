import { useActor } from "@xstate/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { OrganizationRow, useOrganizationReturn } from "./organization-row.tsx";
import { createCategoryOrganizationMachine } from "../../actors/project-category.ts";
import type { Category } from "../../domain/index.ts";
import type {
  ProjectCategoryService,
  ProjectCategoryState,
} from "../../domain/organization.ts";
import {
  Badge,
  Button,
  ColorChoiceField,
  ConfirmDialog,
  ContentContainer,
  DeleteAndReassign,
  Disclosure,
  EmptyState,
  FormActions,
  Heading,
  IconButton,
  Inline,
  InlineNotice,
  List,
  PageHeader,
  SearchField,
  Stack,
  StickyActionBar,
  TextArea,
  TextField,
} from "../../design-system/index.ts";
import { type EditorState, idFor, type LocalUiPath } from "./types.ts";
function matchesSearch(name: string, description = "", search = "") {
  const query = search.trim().toLocaleLowerCase("en-US");
  return !query ||
    [name, description].some((value) =>
      value.toLocaleLowerCase("en-US").includes(query)
    );
}

export function CategoryManager({
  service,
  state,
  initialCreate = false,
  isEmbedded = false,
  onStateChange,
  onNavigate,
  onDirtyChange,
  onEditorOpenChange,
  discardRequest,
  onDirtyDiscarded,
  onComplete,
}: {
  service: ProjectCategoryService;
  state: ProjectCategoryState;
  initialCreate?: boolean;
  isEmbedded?: boolean;
  onStateChange: (state: ProjectCategoryState) => void;
  onNavigate: (path: LocalUiPath) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onEditorOpenChange?: (open: boolean) => void;
  discardRequest?: number;
  onDirtyDiscarded?: () => void;
  onComplete?: () => void;
}) {
  const machine = useMemo(() => createCategoryOrganizationMachine(service), [
    service,
  ]);
  const [snapshot, send] = useActor(machine);
  const [editor, setEditor] = useState<EditorState<Category> | null>(
    initialCreate ? { kind: "create" } : null,
  );
  useOrganizationReturn(editor?.kind === "edit" ? editor.record.id : undefined);
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | undefined>(undefined);
  const [description, setDescription] = useState("");
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [recordDeleted, setRecordDeleted] = useState(false);
  const handledInitialCreate = useRef(false);
  const isSubmittingRef = useRef(false);
  const handledDiscardRequest = useRef(discardRequest ?? 0);
  const editorIdentity = useRef<string | null>(null);
  const referenceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const expense of state.expenses) {
      counts.set(expense.categoryId, (counts.get(expense.categoryId) ?? 0) + 1);
    }
    return counts;
  }, [state.expenses]);
  const replacementOptions = useMemo(() => {
    const uncategorized = state.categories.find((category) => category.system);
    return state.categories.filter((category) =>
      !category.archived && category.id !== uncategorized?.id
    )
      .concat(uncategorized ? [uncategorized] : [])
      .map((category) => ({ id: category.id, label: category.name }));
  }, [state.categories]);
  // The host supplies refreshes. Publish committed results only, or an
  // incoming refresh and an outgoing edit can echo each other indefinitely.
  useEffect(() => {
    send({ type: "category.open", state });
  }, [send, state]);
  useEffect(() => {
    const result = snapshot.context.result;
    if (result) onStateChange(result.state);
  }, [onStateChange, snapshot.context.result]);
  useEffect(() => {
    if (initialCreate && !handledInitialCreate.current) {
      handledInitialCreate.current = true;
      setEditor({ kind: "create" });
    }
  }, [initialCreate]);
  useEffect(() => {
    const nextIdentity = editor === null
      ? null
      : editor.kind === "create"
      ? "create"
      : `edit:${editor.record.id}`;
    const changed = editorIdentity.current !== nextIdentity;
    editorIdentity.current = nextIdentity;
    if (!editor || !changed) return;
    if (editor.kind === "create") {
      setName("");
      setColor(undefined);
      setDescription("");
    } else {
      setName(editor.record.name);
      setColor(editor.record.color);
      setDescription(editor.record.description ?? "");
    }
  }, [editor]);
  useEffect(() => {
    onEditorOpenChange?.(editor !== null);
  }, [editor, onEditorOpenChange]);
  const submitEditor = () => {
    if (
      !name.trim() || !(snapshot.matches("ready") || snapshot.matches("failed"))
    ) return;
    isSubmittingRef.current = true;
    const trimmedDescription = description.trim() || undefined;
    if (editor?.kind === "create") {
      send({
        type: "category.command",
        command: {
          type: "create",
          category: {
            schemaVersion: 1,
            type: "category",
            id: idFor("category"),
            name: name.trim(),
            ...(color ? { color } : {}),
            ...(trimmedDescription ? { description: trimmedDescription } : {}),
            sortOrder: state.categories.length + 1,
            archived: false,
            system: false,
          },
        },
      });
    } else if (editor?.kind === "edit") {
      send({
        type: "category.command",
        command: {
          type: "rename",
          categoryId: editor.record.id,
          name: name.trim(),
          color,
          description: trimmedDescription,
        },
      });
    }
  };
  useEffect(() => {
    if (
      editor &&
      isSubmittingRef.current &&
      snapshot.context.result &&
      snapshot.matches("ready")
    ) {
      isSubmittingRef.current = false;
      if (
        editor.kind === "create" || !matchesSearch(name, description, search)
      ) setSearch("");
      setEditor(null);
      onComplete?.();
    }
  }, [editor, onComplete, snapshot, name, description, search]);
  const dirty = editor !== null && (
    editor.kind === "create"
      ? name.length > 0 || color !== undefined || description.length > 0
      : name !== editor.record.name || color !== editor.record.color ||
        (description.trim() || undefined) !==
          (editor.record.description ?? undefined)
  );
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (editor?.kind !== "edit" || isSubmittingRef.current) return;
    const freshRecord = state.categories.find((category) =>
      category.id === editor.record.id
    );
    if (freshRecord === undefined) {
      setRecordDeleted(true);
      return;
    }
    if (freshRecord === editor.record) return;
    setRecordDeleted(false);
    setEditor({ kind: "edit", record: freshRecord });
    if (!dirty) {
      setName(freshRecord.name);
      setColor(freshRecord.color);
      setDescription(freshRecord.description ?? "");
    }
  }, [dirty, editor, state.categories]);
  useEffect(() => {
    if (
      discardRequest === undefined ||
      discardRequest === handledDiscardRequest.current
    ) return;
    handledDiscardRequest.current = discardRequest;
    setEditor(null);
    isSubmittingRef.current = false;
    onDirtyChange?.(false);
    onDirtyDiscarded?.();
  }, [discardRequest, onDirtyChange, onDirtyDiscarded]);
  const openEditor = (nextEditor: EditorState<Category>) => {
    setRecordDeleted(false);
    setEditor(nextEditor);
  };
  const closeEditor = useCallback(() => {
    send({ type: "category.open", state });
    isSubmittingRef.current = false;
    setEditor(null);
    onComplete?.();
  }, [send, state, onComplete]);
  const goBack = useCallback(() => {
    if (dirty) onNavigate("/categories");
    else closeEditor();
  }, [dirty, onNavigate, closeEditor]);
  const retry = useCallback(() => send({ type: "category.retry" }), [send]);
  const editorKind = editor?.kind;
  const canSubmit = Boolean(name.trim());
  const saving = snapshot.hasTag("saving");
  const failed = snapshot.matches("failed");
  const editorError = snapshot.context.error;
  const editorHeader = useMemo(() => (
    <PageHeader
      title={editorKind === "create" ? "Create category" : "Edit category"}
      headingLevel={1}
      leading={
        <IconButton
          icon={<ArrowLeft />}
          aria-label="Back"
          variant="quiet"
          onPress={goBack}
        />
      }
    />
  ), [editorKind, goBack]);
  // The form submit reads the current draft. Its footer depends on validity
  // and workflow feedback, so another character does not rebuild the actions.
  const editorFeedbackAndActions = useMemo(() => (
    <>
      {recordDeleted
        ? (
          <InlineNotice
            tone="warning"
            title="Category deleted elsewhere"
          >
            This category is gone. Discard the draft to continue.
          </InlineNotice>
        )
        : editorError
        ? (
          <InlineNotice tone="danger" title="Category was not saved">
            {editorError.message}
          </InlineNotice>
        )
        : null}
      <StickyActionBar>
        <FormActions className="local-ui-organization-editor-actions">
          <Button
            type="button"
            variant="secondary"
            onPress={closeEditor}
          >
            {recordDeleted ? "Discard draft" : "Cancel"}
          </Button>
          {failed
            ? (
              <Button
                type="button"
                variant="secondary"
                onPress={retry}
              >
                Retry
              </Button>
            )
            : null}
          <Button
            pending={saving}
            isDisabled={recordDeleted || saving ||
              !canSubmit}
            type="submit"
          >
            Save category
          </Button>
        </FormActions>
      </StickyActionBar>
    </>
  ), [
    recordDeleted,
    editorError,
    failed,
    saving,
    canSubmit,
    closeEditor,
    retry,
  ]);
  if (editor) {
    return (
      <ContentContainer size="form">
        <Stack gap={5}>
          {editorHeader}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submitEditor();
            }}
          >
            <Stack gap={5}>
              <TextField
                label="Category name"
                isRequired
                value={name}
                onChange={setName}
                error={snapshot.context.error?.code === "conflict"
                  ? snapshot.context.error.message
                  : undefined}
              />
              <TextArea
                label="AI matching description (optional)"
                description="Help ChatGPT and receipt scans recognise what belongs here."
                placeholder="For example, café drinks and fika, excluding coffee beans"
                value={description}
                onChange={setDescription}
              />
              <ColorChoiceField
                label="Category color (optional)"
                value={color}
                onValueChange={setColor}
              />
              {color
                ? (
                  <Button
                    type="button"
                    variant="quiet"
                    onPress={() => setColor(undefined)}
                  >
                    Clear color
                  </Button>
                )
                : null}
              {editorFeedbackAndActions}
            </Stack>
          </form>
        </Stack>
      </ContentContainer>
    );
  }
  const searching = Boolean(search.trim());
  const matches = (category: Category) =>
    matchesSearch(category.name, category.description, search);
  const active = state.categories.filter((category) =>
    !category.archived && matches(category)
  );
  const archived = state.categories.filter((category) =>
    category.archived && matches(category)
  );
  const customActive = active.filter((category) => !category.system);
  const moveCategory = (categoryId: string, direction: -1 | 1) => {
    const ordered = state.categories.filter((category) =>
      !category.archived && !category.system
    );
    const index = ordered.findIndex((category) => category.id === categoryId);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= ordered.length) return;
    const next = [...ordered];
    const [moved] = next.splice(index, 1);
    if (moved) next.splice(nextIndex, 0, moved);
    send({
      type: "category.command",
      command: {
        type: "reorder",
        orderedIds: next.map((category) => category.id),
      },
    });
  };
  const uncategorized = state.categories.find((category) => category.system);
  const listContent = (
    <Stack gap={3}>
      {!isEmbedded
        ? (
          <PageHeader
            headingLevel={1}
            title="Manage categories"
            leading={
              <IconButton
                icon={<ArrowLeft />}
                aria-label="Back to organize"
                variant="quiet"
                onPress={() => onNavigate("/organize")}
              />
            }
            actions={
              <Button onPress={() => openEditor({ kind: "create" })}>
                Create category
              </Button>
            }
          />
        )
        : (
          <Inline justify="space-between">
            <Heading size="sm">Categories</Heading>
            <Button onPress={() => openEditor({ kind: "create" })}>
              Create category
            </Button>
          </Inline>
        )}
      <SearchField
        label={null}
        aria-label="Search categories"
        enterKeyHint="search"
        placeholder="Search names and AI hints"
        value={search}
        onValueChange={(value) => {
          setSearch(value);
          setShowArchived(Boolean(value.trim()));
        }}
      />
      {snapshot.context.error
        ? (
          <InlineNotice tone="danger" title="Category change failed">
            {snapshot.context.error.message}
          </InlineNotice>
        )
        : null}
      <List label="Active categories" className="local-ui-organization-list">
        {customActive.map((category, index) => (
          <OrganizationRow
            key={category.id}
            record={category}
            color={category.color}
            detail={category.description}
            onEdit={() => openEditor({ kind: "edit", record: category })}
            order={searching ? undefined : {
              index,
              count: customActive.length,
              disabled: saving,
              move: (direction) => moveCategory(category.id, direction),
            }}
          >
            <ConfirmDialog
              trigger={
                <Button
                  variant="quiet"
                  aria-label={`Archive ${category.name}`}
                  isDisabled={saving}
                >
                  Archive
                </Button>
              }
              title={`Archive ${category.name}?`}
              description="Existing expenses keep this category."
              confirmLabel="Archive category"
              onConfirm={() =>
                send({
                  type: "category.command",
                  command: { type: "archive", categoryId: category.id },
                })}
            />
            <DeleteAndReassign
              trigger={
                <Button
                  variant="quiet"
                  aria-label={`Delete ${category.name}`}
                  isDisabled={saving}
                >
                  Delete
                </Button>
              }
              title={`Delete ${category.name}?`}
              description="All expenses in this category will move to the selected category."
              replacementOptions={replacementOptions.filter((option) =>
                option.id !== category.id
              )}
              defaultReplacementId={uncategorized?.id ?? ""}
              affectedCount={referenceCounts.get(category.id) ?? 0}
              onConfirm={(replacementCategoryId) =>
                send({
                  type: "category.command",
                  command: {
                    type: "delete-and-reassign",
                    categoryId: category.id,
                    replacementCategoryId,
                  },
                })}
            />
          </OrganizationRow>
        ))}
        {uncategorized && matches(uncategorized) && (
          <OrganizationRow
            record={uncategorized}
            trailing={<Badge>Built-in</Badge>}
          />
        )}
      </List>
      {!active.length && !archived.length && (
        <EmptyState title="No matching categories">
          Clear the search or create a category.
        </EmptyState>
      )}
      {archived.length > 0 && (
        <Disclosure
          title={`Archived categories (${archived.length})`}
          isExpanded={showArchived}
          onExpandedChange={setShowArchived}
        >
          <List
            label="Archived categories"
            className="local-ui-organization-list"
          >
            {archived.map((category) => (
              <OrganizationRow
                key={category.id}
                record={category}
                color={category.color}
                detail={category.description}
                onEdit={() => openEditor({ kind: "edit", record: category })}
                trailing={
                  <Button
                    variant="secondary"
                    isDisabled={saving}
                    onPress={() =>
                      send({
                        type: "category.command",
                        command: { type: "restore", categoryId: category.id },
                      })}
                  >
                    Restore
                  </Button>
                }
              />
            ))}
          </List>
        </Disclosure>
      )}
    </Stack>
  );

  return isEmbedded ? listContent : (
    <ContentContainer>
      {listContent}
    </ContentContainer>
  );
}
