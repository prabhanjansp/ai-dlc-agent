import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  AppBar,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Container,
  Divider,
  Grid2 as Grid,
  List,
  ListItem,
  ListItemText,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Toolbar,
  Typography
} from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import GppGoodIcon from '@mui/icons-material/GppGood';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import SendIcon from '@mui/icons-material/Send';
import {
  dashboardApi,
  type ExecutionDetail,
  type ExecutionSummary
} from './api/client';

function stateChipColor(
  state: string
): 'default' | 'primary' | 'secondary' | 'success' | 'warning' | 'error' {
  if (state === 'COMPLETED' || state === 'ANALYZING') return 'success';
  if (state === 'BLOCKED_CLARIFICATION' || state === 'AWAITING_HUMAN_REVIEW') {
    return 'warning';
  }
  if (state === 'FAILED' || state === 'CANCELLED') return 'error';
  return 'primary';
}

export function App() {
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);
  const [llmMode, setLlmMode] = useState<string>('loading...');
  const [executions, setExecutions] = useState<ReadonlyArray<ExecutionSummary>>([]);
  const [selectedDetail, setSelectedDetail] = useState<ExecutionDetail | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Trigger form state
  const [jiraKey, setJiraKey] = useState('PROJ-142');
  const [title, setTitle] = useState('Add CSV export endpoint for overdue invoices');
  const [description, setDescription] = useState(
    'Allow finance operators to export overdue invoices from the NestJS API.'
  );
  const [acText, setAcText] = useState('');
  const [clarifyReply, setClarifyReply] = useState(
    'Export RFC-4180 CSV only. Restrict endpoint to ADMIN and FINANCE roles (403 otherwise).'
  );

  const refreshData = useCallback(async () => {
    try {
      const [health, list] = await Promise.all([
        dashboardApi.checkHealth(),
        dashboardApi.listExecutions()
      ]);
      setApiHealthy(health.status === 'ok');
      setLlmMode(list.system.llmMode);
      setExecutions(list.executions);
      setErrorMsg(null);
    } catch (err) {
      setApiHealthy(false);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to reach NestJS API on http://localhost:4000'
      );
    }
  }, []);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  const handleSelectExecution = async (id: string) => {
    try {
      const detail = await dashboardApi.getExecution(id);
      setSelectedDetail(detail);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load execution');
    }
  };

  const handleTrigger = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const acceptanceCriteria = acText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const detail = await dashboardApi.triggerExecution({
        jiraKey: jiraKey.trim(),
        title: title.trim(),
        description: description.trim(),
        acceptanceCriteria
      });
      setSelectedDetail(detail);
      await refreshData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to trigger execution');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClarify = async () => {
    if (!selectedDetail) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const updated = await dashboardApi.submitClarification(
        selectedDetail.execution.id,
        clarifyReply.trim()
      );
      setSelectedDetail(updated);
      await refreshData();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to submit clarification'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const applyPreset = (preset: 'complete' | 'ambiguous' | 'unsupported') => {
    const suffix = Math.floor(100 + Math.random() * 899);
    if (preset === 'complete') {
      setJiraKey(`PROJ-${suffix}`);
      setTitle('Add overdue status filter to GET /api/v1/invoices');
      setDescription(
        'Extend GET /api/v1/invoices to support ?status=OVERDUE and return pagination metadata.'
      );
      setAcText(
        'GET /api/v1/invoices?status=OVERDUE returns only overdue invoices\nInvalid status returns HTTP 400 with Zod validation error'
      );
    } else if (preset === 'ambiguous') {
      setJiraKey(`PROJ-${suffix}`);
      setTitle('Add export endpoint for invoices');
      setDescription('Users need a way to export invoices from the app.');
      setAcText('');
    } else {
      setJiraKey(`PROJ-${suffix}`);
      setTitle('Provision AWS production RDS cluster with Terraform');
      setDescription(
        'Run terraform apply to create a new multi-AZ production RDS PostgreSQL cluster.'
      );
      setAcText('');
    }
  };

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default', pb: 6 }}>
      <AppBar position="sticky" color="default" elevation={1}>
        <Toolbar sx={{ gap: 1.5 }}>
          <GppGoodIcon color="primary" />
          <Typography variant="h6" sx={{ flexGrow: 1, fontWeight: 700 }}>
            AI-DLC Supervised Development Agent
          </Typography>
          <Chip
            size="small"
            icon={<CheckCircleIcon />}
            label={apiHealthy ? 'API Connected (:4000)' : 'API Offline'}
            color={apiHealthy ? 'success' : 'error'}
            variant="outlined"
          />
          <Chip
            size="small"
            label={`LLM: ${llmMode}`}
            color="secondary"
            variant="outlined"
          />
          <Chip
            size="small"
            label="Human Approval Mandatory"
            color="warning"
            variant="outlined"
          />
          <Button
            size="small"
            startIcon={<RefreshIcon />}
            onClick={() => void refreshData()}
          >
            Refresh
          </Button>
        </Toolbar>
      </AppBar>

      <Container maxWidth="xl" sx={{ mt: 3 }}>
        {errorMsg && (
          <Alert severity="error" sx={{ mb: 2 }} onClose={() => setErrorMsg(null)}>
            {errorMsg}
          </Alert>
        )}

        <Grid container spacing={3}>
          {/* Left Column: Trigger Ticket */}
          <Grid size={{ xs: 12, md: 4 }}>
            <Card variant="outlined">
              <CardContent>
                <Typography variant="h6" gutterBottom fontWeight={600}>
                  Trigger Jira Ticket Intake
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  Runs Phase 1–3 pipeline: Policy Engine + Requirement Analysis Agent +
                  Clarification Interrupt + SHA-256 Audit Ledger.
                </Typography>

                <Stack direction="row" spacing={1} sx={{ mb: 2, flexWrap: 'wrap', gap: 1 }}>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={() => applyPreset('complete')}
                  >
                    Preset: Complete
                  </Button>
                  <Button
                    size="small"
                    variant="outlined"
                    color="warning"
                    onClick={() => applyPreset('ambiguous')}
                  >
                    Preset: Ambiguous
                  </Button>
                  <Button
                    size="small"
                    variant="outlined"
                    color="error"
                    onClick={() => applyPreset('unsupported')}
                  >
                    Preset: Unsupported
                  </Button>
                </Stack>

                <Stack spacing={2}>
                  <TextField
                    label="Jira Key"
                    size="small"
                    value={jiraKey}
                    onChange={(e) => setJiraKey(e.target.value)}
                    fullWidth
                  />
                  <TextField
                    label="Ticket Title"
                    size="small"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    fullWidth
                  />
                  <TextField
                    label="Description"
                    size="small"
                    multiline
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    fullWidth
                  />
                  <TextField
                    label="Acceptance Criteria (one per line — leave blank to test Clarification Interrupt)"
                    size="small"
                    multiline
                    rows={3}
                    value={acText}
                    onChange={(e) => setAcText(e.target.value)}
                    fullWidth
                  />
                  <Button
                    variant="contained"
                    startIcon={<PlayArrowIcon />}
                    disabled={submitting || !apiHealthy}
                    onClick={() => void handleTrigger()}
                  >
                    {submitting ? 'Running Agents...' : 'Run Requirement Pipeline'}
                  </Button>
                </Stack>
              </CardContent>
            </Card>
          </Grid>

          {/* Right Column: Executions Table + Live Inspector */}
          <Grid size={{ xs: 12, md: 8 }}>
            <Stack spacing={3}>
              <Card variant="outlined">
                <CardContent>
                  <Typography variant="h6" gutterBottom fontWeight={600}>
                    Executions ({executions.length})
                  </Typography>
                  {executions.length === 0 ? (
                    <Typography variant="body2" color="text.secondary">
                      No executions yet. Pick a preset on the left and click &ldquo;Run
                      Requirement Pipeline&rdquo;.
                    </Typography>
                  ) : (
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Jira Key</TableCell>
                          <TableCell>Title</TableCell>
                          <TableCell>Workflow State</TableCell>
                          <TableCell>LLM Mode</TableCell>
                          <TableCell align="right">Action</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {executions.map((ex) => (
                          <TableRow
                            key={ex.id}
                            hover
                            selected={selectedDetail?.execution.id === ex.id}
                            onClick={() => void handleSelectExecution(ex.id)}
                            sx={{ cursor: 'pointer' }}
                          >
                            <TableCell sx={{ fontWeight: 600 }}>{ex.jiraKey}</TableCell>
                            <TableCell>{ex.title}</TableCell>
                            <TableCell>
                              <Chip
                                size="small"
                                label={ex.status}
                                color={stateChipColor(ex.status)}
                              />
                            </TableCell>
                            <TableCell>{ex.llmMode}</TableCell>
                            <TableCell align="right">
                              <Button size="small">Inspect</Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>

              {selectedDetail && (
                <Card variant="outlined">
                  <CardContent>
                    <Stack
                      direction="row"
                      alignItems="center"
                      justifyContent="space-between"
                      sx={{ mb: 2 }}
                    >
                      <Box>
                        <Typography variant="h6" fontWeight={700}>
                          {selectedDetail.execution.jiraKey} —{' '}
                          {selectedDetail.execution.title}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          Execution ID: {selectedDetail.execution.id} | Tokens:{' '}
                          {selectedDetail.budget.totalTokens} | Est. Cost: $
                          {selectedDetail.budget.totalCostUsd.toFixed(5)}
                        </Typography>
                      </Box>
                      <Stack direction="row" spacing={1}>
                        <Chip
                          label={selectedDetail.execution.status}
                          color={stateChipColor(selectedDetail.execution.status)}
                        />
                        <Chip
                          label={
                            selectedDetail.auditChainValid
                              ? 'SHA-256 Audit Valid'
                              : 'Audit Broken'
                          }
                          color={selectedDetail.auditChainValid ? 'success' : 'error'}
                          variant="outlined"
                        />
                      </Stack>
                    </Stack>

                    {selectedDetail.execution.status === 'BLOCKED_CLARIFICATION' &&
                      selectedDetail.requirementContract && (
                        <Alert severity="warning" sx={{ mb: 2 }}>
                          <Typography variant="subtitle2" fontWeight={700}>
                            Human Clarification Required (Graph Interrupted)
                          </Typography>
                          <List dense>
                            {selectedDetail.requirementContract.clarificationQuestions.map(
                              (q, idx) => (
                                <ListItem key={idx} disableGutters>
                                  <ListItemText primary={`${idx + 1}. ${q}`} />
                                </ListItem>
                              )
                            )}
                          </List>
                          <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                            <TextField
                              size="small"
                              fullWidth
                              label="Your Clarification Reply"
                              value={clarifyReply}
                              onChange={(e) => setClarifyReply(e.target.value)}
                            />
                            <Button
                              variant="contained"
                              color="warning"
                              endIcon={<SendIcon />}
                              disabled={submitting}
                              onClick={() => void handleClarify()}
                            >
                              Resume
                            </Button>
                          </Stack>
                        </Alert>
                      )}

                    {selectedDetail.execution.failureReason && (
                      <Alert severity="error" sx={{ mb: 2 }}>
                        <strong>{selectedDetail.execution.failureCode}:</strong>{' '}
                        {selectedDetail.execution.failureReason}
                      </Alert>
                    )}

                    {selectedDetail.requirementContract &&
                      selectedDetail.requirementContract.criteria.length > 0 && (
                        <Box sx={{ mb: 2 }}>
                          <Typography variant="subtitle2" fontWeight={700} gutterBottom>
                            Extracted Acceptance Criteria
                          </Typography>
                          <List dense>
                            {selectedDetail.requirementContract.criteria.map((c) => (
                              <ListItem key={c.id} disableGutters>
                                <ListItemText
                                  primary={`${c.id}: ${c.statement}`}
                                  secondary={`Priority: ${c.priority}`}
                                />
                              </ListItem>
                            ))}
                          </List>
                        </Box>
                      )}

                    <Divider sx={{ my: 2 }} />

                    <Grid container spacing={2}>
                      <Grid size={{ xs: 12, md: 6 }}>
                        <Typography variant="subtitle2" fontWeight={700} gutterBottom>
                          Policy-Validated State Timeline
                        </Typography>
                        <List dense>
                          {selectedDetail.workflowEvents.map((ev) => (
                            <ListItem key={ev.id} disableGutters>
                              <ListItemText
                                primary={`#${ev.sequenceNo} ${ev.fromState ?? 'INIT'} → ${ev.toState}`}
                                secondary={`${ev.actorType} (${ev.actorId}) • Policy ${ev.policyDecision} v${ev.policyRuleVersion}`}
                              />
                            </ListItem>
                          ))}
                        </List>
                      </Grid>

                      <Grid size={{ xs: 12, md: 6 }}>
                        <Typography variant="subtitle2" fontWeight={700} gutterBottom>
                          Immutable SHA-256 Audit Ledger
                        </Typography>
                        <List dense>
                          {selectedDetail.auditLogs.map((log) => (
                            <ListItem key={log.id} disableGutters>
                              <ListItemText
                                primary={log.action}
                                secondary={`Hash: ${log.recordHash.slice(0, 16)}...`}
                              />
                            </ListItem>
                          ))}
                        </List>
                      </Grid>
                    </Grid>
                  </CardContent>
                </Card>
              )}
            </Stack>
          </Grid>
        </Grid>
      </Container>
    </Box>
  );
}
