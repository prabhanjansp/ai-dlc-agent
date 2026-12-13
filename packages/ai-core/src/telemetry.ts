import { SpanStatusCode, trace } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import {
  propagateAttributes,
  startActiveObservation
} from '@langfuse/tracing';
import {
  type AgentRole,
  type LlmProviderName,
  redactSensitiveObject,
  redactSensitiveText,
  type WorkflowState
} from '@ai-dlc/shared';

export interface TelemetryInitOptions {
  readonly serviceName: string;
  readonly enableLangfuse?: boolean;
}

export interface TelemetryHandle {
  readonly sdk: NodeSDK;
  readonly langfuseProcessor: LangfuseSpanProcessor | null;
  shutdown(): Promise<void>;
}

export function initializeTelemetry(
  options: TelemetryInitOptions
): TelemetryHandle {
  const hasLangfuseKeys = Boolean(
    process.env['LANGFUSE_PUBLIC_KEY'] && process.env['LANGFUSE_SECRET_KEY']
  );
  const useLangfuse = options.enableLangfuse ?? hasLangfuseKeys;
  const langfuseProcessor = useLangfuse ? new LangfuseSpanProcessor() : null;

  const sdk = new NodeSDK({
    serviceName: options.serviceName,
    spanProcessors: langfuseProcessor ? [langfuseProcessor] : []
  });

  sdk.start();

  return {
    sdk,
    langfuseProcessor,
    async shutdown(): Promise<void> {
      if (langfuseProcessor) {
        await langfuseProcessor.forceFlush();
      }
      await sdk.shutdown();
    }
  };
}

export interface TracedGenerationContext {
  readonly executionId: string;
  readonly jiraKey?: string;
  readonly agentRole: AgentRole;
  readonly workflowState: WorkflowState;
  readonly provider: LlmProviderName;
  readonly modelId: string;
  readonly promptTemplateId: string;
  readonly promptVersion: string;
  readonly systemPrompt: string;
  readonly userPrompt: string;
}

export interface TracedGenerationOutcome<T> {
  readonly result: T;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly observationId: string | null;
}

export async function runTracedGeneration<T>(
  ctx: TracedGenerationContext,
  fn: () => Promise<{
    result: T;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
  }>
): Promise<TracedGenerationOutcome<T>> {
  const tracer = trace.getTracer('ai-dlc.ai-core');
  const spanName = `llm.generate.${ctx.agentRole.toLowerCase()}`;

  return propagateAttributes(
    {
      sessionId: ctx.executionId,
      tags: [
        `role:${ctx.agentRole}`,
        `state:${ctx.workflowState}`,
        `provider:${ctx.provider}`,
        ...(ctx.jiraKey ? [`jira:${ctx.jiraKey}`] : [])
      ]
    },
    async () =>
      startActiveObservation(
        spanName,
        async (langfuseObs) => {
          return tracer.startActiveSpan(spanName, async (otelSpan) => {
            otelSpan.setAttributes({
              'aidlc.execution_id': ctx.executionId,
              'aidlc.agent_role': ctx.agentRole,
              'aidlc.workflow_state': ctx.workflowState,
              'gen_ai.system': ctx.provider,
              'gen_ai.request.model': ctx.modelId,
              'aidlc.prompt_template_id': ctx.promptTemplateId,
              'aidlc.prompt_version': ctx.promptVersion
            });

            langfuseObs.update({
              input: {
                system: redactSensitiveText(ctx.systemPrompt),
                user: redactSensitiveText(ctx.userPrompt)
              },
              metadata: {
                agentRole: ctx.agentRole,
                workflowState: ctx.workflowState,
                promptTemplateId: ctx.promptTemplateId,
                promptVersion: ctx.promptVersion
              }
            });

            try {
              const executed = await fn();
              otelSpan.setAttributes({
                'gen_ai.usage.input_tokens': executed.inputTokens,
                'gen_ai.usage.output_tokens': executed.outputTokens,
                'aidlc.cost_usd': executed.costUsd
              });
              otelSpan.setStatus({ code: SpanStatusCode.OK });

              langfuseObs.update({
                output: redactSensitiveObject(executed.result),
                metadata: {
                  modelId: ctx.modelId,
                  inputTokens: executed.inputTokens,
                  outputTokens: executed.outputTokens,
                  costUsd: executed.costUsd,
                  promptVersion: ctx.promptVersion
                }
              });

              const obsId =
                typeof langfuseObs.id === 'string' ? langfuseObs.id : null;
              return {
                ...executed,
                observationId: obsId
              };
            } catch (error) {
              const message =
                error instanceof Error
                  ? redactSensitiveText(error.message)
                  : 'Unknown LLM generation error';
              otelSpan.setStatus({
                code: SpanStatusCode.ERROR,
                message
              });
              throw error;
            } finally {
              otelSpan.end();
            }
          });
        }
      )
  );
}
