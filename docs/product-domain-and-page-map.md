# Product Domain And Page Map

This document describes the main domain areas of ARK Forecasting and how they map to the current frontend product surface.

## Product Purpose

ARK Forecasting is a demand-forecasting and replenishment planning application for multi-SKU, multi-location retail or inventory-driven businesses.

The product currently focuses on:
- ingesting historical demand data
- generating forecast runs
- evaluating forecast quality
- supporting scenario edits and run comparison
- surfacing replenishment risk
- turning forecast outputs into dashboards, KPI views, and reports

## Main Domain Concepts

Core business objects:
- tenant
- user
- subscription / plan
- uploaded file or connected source
- inventory snapshot
- forecast run
- scenario run
- run artifacts
- replenishment signal
- notification
- saved report
- Copilot interaction

## Primary Navigation Areas

The main app navigation is defined from the current route structure and sidebar.

Primary product areas:
- `/overview`
- `/dashboard`
- `/forecasts/forecasting-summary`
- `/forecasts/forecast-navigator`
- `/forecasts/forecast-editor`
- `/kpis`
- `/kpis/kpi-navigator`
- `/reports`
- `/reports/saved-reports`
- `/replenishments`
- `/data-input`
- `/notifications`
- `/users`
- `/account-and-subscription`
- `/profile`
- `/help-center`

## Page Responsibilities

### 1. Data Input

Route:
- `/data-input`

Main purpose:
- bring forecast-compatible data into the system
- configure forecasting defaults
- provide gated setup and management UI for external sources
- preview the selected run's distinct-SKU usage against the workspace's remaining monthly allowance before uploading or starting a forecast

Main sections:
- data source configuration
- file upload
- inventory snapshot upload
- field mapping
- advanced settings
- connector import setup
- source health / recent source activity
- SKU forecast-usage preflight and quota blocking
- run forecast actions
- onboarding Copilot

Main frontend area:
- `components/data-input-page/*`

### 2. Dashboard

Route:
- `/dashboard`

The dashboard shows the current portfolio, using the latest completed baseline for each SKU and store. It opens in Chart view with **Next 30 Days**, **All Stores** and **All Risk Levels** selected.

Main sections:
- top metric tiles
- demand forecast overview chart
- demand / item table
- right-side alerts and exception panels
- metric details modal
- item detail modal

How the filters work

- The horizon is 7, 14, 21 or 30 calendar days, starting at the first available forecast date on or after today (UTC). For an entirely historical portfolio, it starts at the earliest available forecast date. Every store uses the same window. Missing dates stay missing, and a recorded zero counts as a zero-forecast day.
- Store and risk select SKU/store pairs for the tiles, chart, table, SKU details and replenishment exceptions. High Risk includes Critical and High. Low Risk includes Healthy and Low. A pair without an assessed signal displays **Unavailable** under All Risk Levels and keeps its forecast. The notice gives the number of unassessed pairs. High-Risk Replenishment counts assessed pairs and displays a dash when none can be assessed. After a signals outage, **Retry stock risk** reloads the current horizon. ABC remains the separate sales classification.
- The two store selectors stay in sync. Table search narrows the rows and CSV export. **Reset Filters** clears the search and restores the three filter defaults in the current view.
- **Total Series** counts matching SKU/store pairs. **Top Store Exposure** sums forecast units across those pairs per store. **Forecasting Accuracy** uses historical validation for the selected series, weighted by actual volume where available, with matched historical actuals and forecasts as a fallback. A selection without measurable accuracy displays a dash. Run notifications and the portfolio provenance badge describe the wider portfolio.

The dashboard reads daily forecasts, SKU metadata, report validation and merged forecast values. It requests live replenishment signals for the chosen horizon at `/api/get-replenishment-signals?horizon=N`. The same endpoint also accepts 60 days for the replenishment shortlist. [Filter calculations](../lib/dashboard-view.ts) · [Dashboard controls](../components/dashboard/dashboard.tsx) · [Signals endpoint](../app/api/get-replenishment-signals/route.ts)

### 3. Overview

**Stockout Risk SKUs** counts High and Critical SKU/store pairs over 30 days. The percentage is their share of assessed pairs. An unavailable signal source leaves the metric blank and the Stock Risk and Priority Actions tabs identify the outage. Forecast quality actions remain available when their data loads.

Route:
- `/overview`

Main purpose:
- provide a broader executive overview and demand snapshot

In **Stock Risk** or **Priority Actions**, choose **View details** for the SKU and store. Stock details show the reason, on-hand quantity, days of cover and reorder guidance. Forecast-error details show the average error and bias for matching actual and forecast periods. Combined alerts show both. **Review replenishment** opens the shortlist with its SKU search and store filter. **Review forecast** selects the SKU and store in Forecast Navigator. Both links carry the portfolio series’ source run. Rows without run provenance show their available details and link to the general destination.

**Total Forecast** plots forecast units in solid teal and the upper 80% bound in dashed amber, with light and dark variants and a matching legend and tooltip. Each line shows its own daily total. A date with a missing upper bound for a contributing series leaves a gap in the bound. [Overview controls](../components/home/overview-insight-details.tsx) · [Chart](../components/chart-area-interactive.tsx)

### 4. Forecasting Summary

Route:
- `/forecasts/forecasting-summary`

Main purpose:
- tabular summary of the generated run outputs
- show 30-day planned demand from the complete adjustment-aware forecast artifact
- explain inventory risk using stock on hand, days of cover, and lead time
- compare baseline quantity/revenue with scenario quantity/revenue when available

Primary data:
- `monthly_forecasts.json`
- `monthly_totals.json`
- `report_summary.json`
- metadata and validation sections embedded in run summary

Main frontend area:
- `components/forecasting-summary/*`

### 5. Forecast Navigator

Route:
- `/forecasts/forecast-navigator`

Main purpose:
- inspect run outputs by item, period, and compare-run context
- understand baseline vs adjusted forecast movement

Main sections:
- run selection
- compare-run overlay
- chart
- forecast table
- detail cards

Primary data:
- `sku_forecast_values.json`
- run metadata and summary

Main frontend area:
- `components/forecast-navigator/*`

### 6. Forecast Editor

Route:
- `/forecasts/forecast-editor`

Main purpose:
- create scenario edits and overrides
- compare base vs edited values

This is the run-adjustment workflow rather than a model retraining workflow.
The Scenario Builder owns the primary run action: price scenarios do not require grid edits or a price projection embedded in a legacy baseline artifact, while manual override scenarios require at least one edited adjustment cell. Price history is resolved and validated from the baseline run's original source snapshot by the scenario runtime.

Main frontend area:
- `components/forecast-editor/*`

### 7. KPIs

Route:
- `/kpis`

Main purpose:
- explain forecast quality and operational risk at run level and series level

Main sections:
- baseline/scenario run selection
- KPI cards
- trend charts
- risk table / worklist
- method and ABC-class breakdowns
- recent run context

Primary data:
- `report_summary.json`
- `monthly_totals.json`
- per-series validation metrics in summary
- replenishment signals
- recent runs

Main frontend area:
- `components/kpis/*`

### 8. KPI Explorer

Route:
- `/kpis/kpi-navigator`

Main purpose:
- inspect a selected SKU/store in more depth
- move from aggregate KPI interpretation into item-level detail
- compare validation and adjustment-aware planned forecast values for a selected baseline or scenario run

Main frontend area:
- `components/kpi-navigator/*`

### 9. Replenishments

Route:
- `/replenishments`

Main purpose:
- convert forecast outputs and inventory position into replenishment actions
- compare baseline and scenario run effects through the shared run selector
- share a shortlist with its run, horizon, search, store and risk filters in the URL. Horizon choices are 14, 30 and 60 days, with 30 as the default.

Main sections:
- risk summary cards based on live signals. An unavailable source shows a retry action and withholds the shortlist and its quantities.
- stock coverage, a provider report guide and a direct link to the Inventory Snapshot tab
- **Enter stock counts** searches all pairs from the selected run. **Add count** or **Update count** opens the row directly. The common date applies to entered quantities in this batch. A blank field keeps the old value.
- `PATCH /api/inventory-snapshot` validates run membership, checks the stock version and merges exact SKU/store counts. A conflict keeps the draft and asks the user to reload the latest values. The shortlist updates after save.
- Data Input can offer Xero, MYOB Business or AccountRight report instructions after success. The existing pre-upload export help stays collapsed. The CSV route replaces the entire active stock list.
- SKU worklist
- priority exceptions
- detail dialog

Primary data:
- the live signals API uses SKU metadata, adjustment-aware forecasts, legacy daily rows and the current inventory snapshot. Missing demand for one pair keeps that pair available for count entry with **Unavailable** risk. A measured zero-demand window remains distinct.

Main frontend area:
- `components/replenishments/replenishments-page.tsx`

### 10. Reports

Route:
- `/reports`

Main purpose:
- compare every eligible run from the paginated history API. The table initially displays up to 100 matching runs. **Show more runs** expands the table. Counts, saved snapshots and exports cover the entire matching set. A failed history page offers **Retry** and disables saving and exporting until the complete list loads.
- inspect run quality and scenario history
- save report definitions
- choose **Export reports** to download the runs matching the active search, status, model and date filters. The file-type picker offers JSON, CSV and PDF. CSV keeps the run comparison columns, JSON contains structured run rows, and PDF shows the details and metrics for each run.

Main sections:
- report KPI cards
- run comparison / run history table
- save report controls
- scenario and exception summaries

Main frontend area:
- `components/reports/*`

### 11. Saved Reports

Route:
- `/reports/saved-reports`

Main purpose:
- manage saved report definitions and report snapshots
- open and update an existing definition, save a working report as a new definition, or duplicate a library entry
- choose **Download** on a row or **Download (n)** after selecting reports. Both open the same file-type picker as the report builder. A bulk download includes all checked reports in one file, including selections hidden by a subsequent search.
- Each saved-report export contains criteria and the captured snapshot. A single-row JSON download returns a definition object. Bulk JSON returns an array even for one selection. CSV has one row per definition, and each definition starts on a new PDF page.

Main frontend area:
- `components/saved-reports/*`
- [Shared file-type picker](../components/reports/report-download-dialog.tsx) and [file generation](../lib/report-downloads.ts)

### 12. Notifications

Route:
- `/notifications`

Main purpose:
- surface forecast run and connector sync updates

Main frontend area:
- `components/notifications/*`

### 13. Users

Route:
- `/users`

Main purpose:
- manage tenant users, roles, invites, and seat visibility

Current role model:
- admin
- manager

Main frontend area:
- `components/users/users-page.tsx`

### 14. Account And Subscription

Route:
- `/account-and-subscription`

Main purpose:
- show Free or paid plan state, monthly SKU-run usage, seat/store/history allowances, billing actions, and upgrade/change-plan behavior

The shared header shows the Free allowance and **View Plans** only when the latest successful response from `/api/auth/me` explicitly sets `is_on_free_plan` to true. Both controls stay hidden while the profile loads or refreshes, and when a request fails. [Site header](../components/site-header.tsx)

### 15. Profile

Route: `/profile`

Displays support-access, MFA, personal token, profile and password controls. Several controls are local UI or have no submit action. The working login recovery path is under `/reset-password`. Verify end-to-end behaviour before advertising these profile capabilities.

### 16. Help Center

Route:
- `/help-center`

Main purpose:
- user support and guided assistance entry point

## Cross-Cutting Product Themes

There are a few themes that cut across multiple pages:

### Run-centric design
- most analytical pages are anchored around the latest run or a selected run

### Multi-SKU and multi-location support
- many tables and filters operate on SKU-location series, not just SKU

### Scenario editing
- edited runs are tracked as child/scenario runs, not as destructive overwrites

### Forecast quality interpretation
- KPI pages, reports, and Copilot all rely on validation metrics in run summaries

### Replenishment as a downstream workflow
- replenishment is not the forecasting engine itself
- it consumes forecast demand plus current inventory assumptions/snapshots

## Supporting System Areas

### API layer
- `app/api/*`

This layer translates frontend page needs into:
- AppSync queries/mutations
- raw bucket upload flows
- connector management actions
- inventory snapshot actions
- help center submission

### Copilot
- `components/copilot/forecast-copilot-provider.tsx`
- `forecasting-core/src/orchestrator/copilot-kb/*`

Copilot is page-aware and run-aware, and is intended to explain app behavior, metrics, and operational risk rather than act as a general chat assistant.

## Product Boundary

The current product is not a full ERP, WMS, or BI suite.

It is strongest when treated as:
- a forecasting workspace
- a run comparison and scenario editing surface
- a replenishment insight tool
- a planning/reporting product for inventory-driven teams

That boundary is useful to preserve while the product matures.
