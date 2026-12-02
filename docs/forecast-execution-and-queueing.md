# Forecast Execution And Queueing

The release-priority implementation commits start records and quota together. A DynamoDB stream relays the saved run payload to SQS. Data Input reuses its request ID when retrying an unconfirmed start. Local batch completion and its parent counter change transactionally. See the [current dispatch and recovery contract](../../docs/operations.md#dispatch-recovery) for rollout and redrive.


This document explains what happens after a user uploads a forecast CSV. It describes the execution paths defined by the current orchestrator and Terraform configuration.

## Short Version

1. The browser uploads a CSV to the tenant's raw S3 area using a pre-signed URL.
2. The dashboard asks the backend to start a forecast run.
3. The orchestrator validates the file again, creates a snapshot and run record, then selects either local or global execution.
4. A global run is one global-runs SQS message consumed by the main R Lambda.
5. A local run uses SQS to split the work by SKU-location series and process those small groups in parallel.
6. The forecast runtime writes artifacts to the tenant's S3 run prefix. Local batches are aggregated into one final artifact set.
7. Dashboard pages read the final artifacts through dashboard API routes.

The CSV is not sent directly to the ECR image from the browser. The ECR image is the Lambda runtime implementation; it reads the tenant-scoped CSV from S3 after the backend has accepted the run.

## Upload And Run Creation

### 1. Upload

From `/data-input`:

1. The browser validates the selected CSV before upload.
2. The dashboard requests a pre-signed upload URL from `app/api/upload-url/route.ts`.
3. The browser uploads directly to the tenant's raw S3 prefix, initially under the quarantine upload path.
4. The dashboard calls `app/api/forecast/start/route.ts` when the user starts forecasting.

The browser never receives direct DynamoDB or forecast-runtime credentials.

### 2. Backend validation and records

The forecast-start API calls the orchestrator's `startForecastRun` action. The orchestrator:

- verifies the tenant and accepted S3 key
- reads the CSV from S3
- repeats plan, CSV shape, target-column, history, and series-limit checks
- saves tenant forecast settings
- creates a snapshot record and a forecast-run record in DynamoDB
- sets the run to `QUEUED`, then `DISPATCHING` or `RUNNING`

The resulting artifact root is tenant and run scoped:

`tenant-artifacts/<tenantId>/runs/<runId>/`

## Choosing Local Or Global

The selected `mode` determines the execution path. The selected model still controls the forecasting method inside the R runtime.

| Mode | Purpose | Execution shape |
| --- | --- | --- |
| `global` | Run the selected global forecast strategy over the accepted dataset. | One message consumed through the main forecast Lambda’s SQS event-source mapping. |
| `local` | Forecast individual SKU-location time series. This is the normal distributed local-model path. | One dispatch message, then one SQS message per small group of series. |

`local` does not mean a user's computer. Both modes execute in AWS Lambda using the same ECR image containing the R runtime.

### Global mode

The orchestrator sends the run payload to global-runs SQS. The main R Lambda consumes one message per invocation, reads the accepted CSV and publishes the artifacts. The same queue receives scenario adjustments. The stored execution label `direct_lambda` identifies this single-worker path. With fewer than three usable series, the R runtime falls back from the requested global model to local ARIMA and records the executed mode.

The mapping uses `forecast_global_max_concurrency`, defaulting to 2 in variables.tf. Confirm the applied setting for the target environment.

### Local mode

For local mode, the backend first limits a run to `100` SKU-location series. It then follows this path:

```text
raw CSV in S3
    |
    v
local-runs SQS queue
    |
    v
orchestrator Lambda creates a series manifest
    |
    v
local-batches SQS queue
    |
    v
dedicated local batch worker Lambda (R ECR image)
    |
    v
per-batch S3 artifacts -> final aggregation -> run-root artifacts
```

The dispatch step reads the CSV, resolves its SKU and store columns, and builds a manifest of `series_key` values. A series is one SKU or one SKU-location combination, depending on the uploaded columns.

The configured local batch size is currently `2` series, via `FORECAST_LOCAL_BATCH_SIZE`. It is not a ten-thousand-record batch. For example:

- `40` local series create `20` batch messages.
- The local limit of `100` series creates at most `50` batch messages at the current batch size.
- Each batch still reads the source data, then filters it to its assigned series keys before forecasting.

The local-batches event-source mapping uses `local_batch_worker_max_concurrency`, defaulting to 2 in variables.tf. The global and local mappings can be configured independently.

## Artifact Writing And Aggregation

Each global run writes its artifacts directly to the run root. A local batch writes its intermediate artifacts under a batch-specific prefix, for example:

`tenant-artifacts/<tenantId>/runs/<runId>/batches/batch-0001/`

Batch completion updates DynamoDB counters. The batch that observes all batches completed atomically claims aggregation, reads the intermediate outputs, combines them, and writes the final run-root artifacts:

- `daily_forecasts.json`
- `monthly_forecasts.json`
- `monthly_totals.json`
- `metadata.json`
- `report_summary.json`
- `replenishment_signals.json`
- `sku_forecast_values.json`
- `forecast_vintages.json`

The aggregation guard prevents two batches from publishing competing final outputs. Run-scoped pages use these run-root artifacts and do not need to know whether the run was global or local.

After completion, local and global run-root artifacts enter the same orchestrator-owned portfolio merge path. Forecast workers do not write a mutable tenant projection. The orchestrator builds an immutable fingerprinted portfolio version from completed baseline runs, incrementally reusing the preceding version when available. This keeps run artifacts isolated while making local-to-global, global-to-local, and repeated same-mode sequences deterministic.

On Data Input, `Merge with current portfolio` updates uploaded SKU/location pairs and retains all others. `Replace current portfolio` is the explicit retirement operation: omitted pairs disappear from operational views, while their historical run artifacts remain selectable.

## Why SQS Polling Exists

Terraform creates three enabled event-source mappings. One polls global runs, one polls local dispatch and one polls local batches. Each consumes one message per invocation. Queue activity and browser status updates are independent. Mapping concurrency and the number of active mappings matter when estimating idle and busy queue costs.

## Global Failure Queue

Global-runs SQS has a redrive policy targeting the global-failures queue with maxReceiveCount 3. The failure queue retains messages for 14 days and has no Lambda mapping. Inspect the run status, original message and worker logs before deciding on recovery. R can catch a model error and mark the run FAILED while its SQS entrypoint returns success, so monitor run failures independently of the DLQ. The two local queues have no redrive policy in this module.

## Example: A 40-Series Local Run

1. The user uploads a sales-history CSV from `/data-input`.
2. The CSV is written to the tenant raw S3 prefix.
3. The user selects local mode and starts the run.
4. The orchestrator validates the file, creates the snapshot/run records, and sends one local dispatch message.
5. The dispatcher discovers `40` series, writes a manifest, and sends `20` two-series batch messages.
6. The local batch mapping processes them up to its configured concurrency.
7. Each worker writes its batch artifacts and increments its run counter.
8. After the twentieth successful batch, one worker aggregates the batch outputs into the run-root artifact set and marks the run `DONE`.
9. The dashboard, KPIs, reports, and replenishment pages read the final run-root artifacts.

## Cost And Safety Boundaries

- Browser uploads use pre-signed S3 URLs; the browser does not run the forecasting code.
- Backend validation and plan limits constrain rows, series, history, and target values before work starts.
- Tune the global and local-batch mapping limits independently and confirm the values in the deployed account.
- Inspect age and backlog on the three work queues and message count on the global DLQ.
- The current two-series local batch size is intentionally conservative. Increasing it could reduce per-run SQS message count, but should only be changed after measuring R duration and memory use because oversized batches can cause retries or timeouts.

## Relevant Code

- Dashboard upload/start: `inventory-dashboard/app/api/upload-url/route.ts`, `inventory-dashboard/app/api/forecast/start/route.ts`
- Orchestration and local dispatch: `forecasting-core/src/orchestrator/lib/handlers.js`
- R forecast and aggregation: `forecasting-core/src/scripts/forecast.R`
- Lambda and queue infrastructure: `forecasting-core/terraform/lambda.tf`, `forecasting-core/terraform/sqs.tf`
