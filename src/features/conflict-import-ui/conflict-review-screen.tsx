import { useState } from "react";
import {
  Badge,
  Banner,
  Button,
  ContentContainer,
  DefinitionList,
  ErrorState,
  Heading,
  Inline,
  PageHeader,
  Progress,
  Section,
  Skeleton,
  Stack,
  Text,
} from "../../design-system/index.ts";
import { ConflictDetail } from "./conflict-detail.tsx";
import { ConflictList } from "./conflict-list.tsx";
import type {
  ConflictGroupViewModel,
  ConflictReviewScreenProps,
  ConflictReviewViewModel,
  TechnicalDetailsViewModel,
} from "./types.ts";

export type { ConflictReviewScreenProps };

function conflictProgressLabel(
  model: ConflictReviewViewModel,
  group: ConflictGroupViewModel | undefined,
): string | undefined {
  if (group === undefined) return undefined;
  const current = Math.min(model.completedCount + 1, model.groups.length);
  return "Conflict " + current + " of " + model.groups.length;
}

function TechnicalDetailsDisclosure({ details }: {
  readonly details: TechnicalDetailsViewModel;
}) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Section className="conflict-import-technical-details">
      <Button
        variant="quiet"
        aria-expanded={isOpen}
        onPress={() => setIsOpen((current) => !current)}
      >
        Technical details
      </Button>
      {isOpen
        ? (
          <Stack
            gap={3}
            className="conflict-import-technical-details__content"
            role="region"
            aria-label="Technical details"
          >
            <DefinitionList
              items={[
                {
                  term: "Record ID",
                  description: <code>{details.recordId}</code>,
                },
                {
                  term: "Conflict group ID",
                  description: <code>{details.groupId}</code>,
                },
                {
                  term: "Parent revisions",
                  description: (
                    <code>
                      {details.parentRevisionIds.join(", ") || "None"}
                    </code>
                  ),
                },
                ...(details.candidateRevisionIds === undefined ? [] : [{
                  term: "Candidate revisions",
                  description: (
                    <code>
                      {details.candidateRevisionIds.join(", ") || "None"}
                    </code>
                  ),
                }]),
              ]}
            />
          </Stack>
        )
        : null}
    </Section>
  );
}

export function ConflictReviewScreen({
  viewModel,
  onBack,
  onOpenGroup,
  onShowList,
  onChooseCandidate,
  onCustomValueChange,
  onChooseCustom,
  onKeepEdited,
  onDeleteRecord,
  onSubmit,
  onRetry,
}: ConflictReviewScreenProps) {
  const activeGroup = viewModel.groups.find((group) =>
    group.id === viewModel.activeGroupId
  );
  const heading = conflictProgressLabel(viewModel, activeGroup);

  return (
    <ContentContainer size="review" className="conflict-import-ui">
      <Stack gap={5}>
        <PageHeader
          title="Conflicts"
          headingLevel={1}
          description={heading}
          leading={<Button variant="quiet" onPress={onBack}>Back</Button>}
          status={viewModel.groups.length
            ? <Badge tone="warning">{viewModel.groups.length} unresolved</Badge>
            : undefined}
        />

        {viewModel.connectivity === "offline"
          ? (
            <Banner tone="warning" title="Offline">
              Resolutions are saved locally and will sync when you reconnect.
            </Banner>
          )
          : viewModel.connectivity === "reconnecting"
          ? (
            <Banner tone="info" title="Reconnecting">
              You can still resolve conflicts.
            </Banner>
          )
          : null}

        {viewModel.phase === "loading"
          ? (
            <Stack gap={4} aria-label="Loading conflicts">
              <Progress label="Loading conflicts" indeterminate />
              <Stack
                gap={3}
                className="conflict-import-loading-blocks"
                aria-hidden="true"
              >
                <Skeleton />
                <Skeleton />
                <Skeleton />
              </Stack>
            </Stack>
          )
          : viewModel.phase === "completed" || viewModel.groups.length === 0
          ? <Heading size="sm">No conflicts need review</Heading>
          : (
            <>
              {viewModel.phase === "error"
                ? (
                  <ErrorState
                    title="Conflict review needs attention"
                    action={viewModel.error?.retryable
                      ? (
                        <Button variant="secondary" onPress={onRetry}>
                          Retry
                        </Button>
                      )
                      : undefined}
                  >
                    {viewModel.error?.message ??
                      "The conflict workflow could not continue."}
                  </ErrorState>
                )
                : null}
              <Stack
                gap={5}
                className="conflict-import-master-detail"
                data-pane={viewModel.pane}
              >
                <Section className="conflict-import-list-pane">
                  <Stack gap={3}>
                    <Inline justify="space-between" gap={2}>
                      <Heading level={2} size="sm">Unresolved records</Heading>
                      <Text size="label" tone="muted">
                        {viewModel.groups.length} remaining
                      </Text>
                    </Inline>
                    <ConflictList
                      groups={viewModel.groups}
                      activeGroupId={viewModel.activeGroupId}
                      onOpenGroup={onOpenGroup}
                    />
                  </Stack>
                </Section>
                <Section className="conflict-import-detail-pane">
                  {activeGroup
                    ? (
                      <Stack gap={4}>
                        <Button
                          variant="quiet"
                          className="conflict-import-mobile-back"
                          onPress={onShowList}
                        >
                          Back to conflict list
                        </Button>
                        <ConflictDetail
                          group={activeGroup}
                          phase={viewModel.phase}
                          onChooseCandidate={onChooseCandidate}
                          onCustomValueChange={onCustomValueChange}
                          onChooseCustom={onChooseCustom}
                          onKeepEdited={onKeepEdited}
                          onDeleteRecord={onDeleteRecord}
                          onSubmit={onSubmit}
                        />
                        {activeGroup.technicalDetails
                          ? (
                            <TechnicalDetailsDisclosure
                              details={activeGroup.technicalDetails}
                            />
                          )
                          : null}
                      </Stack>
                    )
                    : (
                      <Heading size="sm">
                        Choose a conflict to compare changes
                      </Heading>
                    )}
                </Section>
              </Stack>
            </>
          )}
      </Stack>
    </ContentContainer>
  );
}
