import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { SlidersHorizontal } from "lucide-react"
import type React from "react"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { NEEDS_ATTENTION_CLASS } from "@/components/data-input-page/accounting-export-help"

type FieldConfigurationSectionProps = {
  uploadedColumns: string[]
  /** Set when the columns come from a converted Xero or MYOB export: "Xero" or "MYOB". */
  mappingSourceLabel: string | null
  /** Original columns of a standard CSV, for choosing which one holds the date. Empty for exports. */
  dateColumnOptions: string[]
  dateColumnName: string
  onDateColumnChange: (column: string) => void
  dateFormat: string
  setDateFormat: React.Dispatch<React.SetStateAction<string>>
  skuColumnName: string
  setSkuColumnName: React.Dispatch<React.SetStateAction<string>>
  storeColumnName: string
  setStoreColumnName: React.Dispatch<React.SetStateAction<string>>
  targetVariable: string
  setTargetVariable: React.Dispatch<React.SetStateAction<string>>
  onHandColumnName: string
  setOnHandColumnName: React.Dispatch<React.SetStateAction<string>>
  inventorySnapshotColumns: string[]
  inventorySkuColumnName: string
  setInventorySkuColumnName: React.Dispatch<React.SetStateAction<string>>
  inventoryStoreColumnName: string
  setInventoryStoreColumnName: React.Dispatch<React.SetStateAction<string>>
  inventoryOnHandColumnName: string
  setInventoryOnHandColumnName: React.Dispatch<React.SetStateAction<string>>
  priceColumnName: string
  setPriceColumnName: React.Dispatch<React.SetStateAction<string>>
  holidayColumnName: string
  setHolidayColumnName: React.Dispatch<React.SetStateAction<string>>
  promotionColumnName: string
  setPromotionColumnName: React.Dispatch<React.SetStateAction<string>>
  openStatusColumnName: string
  setOpenStatusColumnName: React.Dispatch<React.SetStateAction<string>>
  portfolioUpdateMode: "merge" | "replace"
  setPortfolioUpdateMode: React.Dispatch<React.SetStateAction<"merge" | "replace">>
}

export const FieldConfigurationSection = ({
  uploadedColumns,
  mappingSourceLabel,
  dateColumnOptions,
  dateColumnName,
  onDateColumnChange,
  dateFormat,
  setDateFormat,
  skuColumnName,
  setSkuColumnName,
  storeColumnName,
  setStoreColumnName,
  targetVariable,
  setTargetVariable,
  onHandColumnName,
  setOnHandColumnName,
  inventorySnapshotColumns,
  inventorySkuColumnName,
  setInventorySkuColumnName,
  inventoryStoreColumnName,
  setInventoryStoreColumnName,
  inventoryOnHandColumnName,
  setInventoryOnHandColumnName,
  priceColumnName,
  setPriceColumnName,
  holidayColumnName,
  setHolidayColumnName,
  promotionColumnName,
  setPromotionColumnName,
  openStatusColumnName,
  setOpenStatusColumnName,
  portfolioUpdateMode,
  setPortfolioUpdateMode,
}: FieldConfigurationSectionProps) => {
  const hasUploadedColumns = uploadedColumns.length > 0
  const fromExport = mappingSourceLabel ? (
    <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
      From {mappingSourceLabel}
    </Badge>
  ) : null
  const dateColumnMissing = dateColumnOptions.length > 0 && !dateColumnName
  // The badge sits beside the control rather than in the label, so labels stay on one line and rows stay aligned.
  const withBadge = (control: React.ReactNode, badge: React.ReactNode) =>
    badge ? <div className="flex flex-wrap items-center gap-2">{control}{badge}</div> : control
  const optionalValue = (value: string) => (value && value.length > 0 ? value : "__none__")

  const renderUploadedColumnSelect = (
    id: string,
    value: string,
    onChange: (value: string) => void,
    placeholder: string,
    required = false,
    columns = uploadedColumns,
    badge: React.ReactNode = null
  ) => withBadge(
    <Select
      value={required ? value : optionalValue(value)}
      onValueChange={(next) => onChange(next === "__none__" ? "" : next)}
    >
      <SelectTrigger id={id}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {!required && <SelectItem value="__none__">Not mapped</SelectItem>}
        {columns.map((column) => (
          <SelectItem key={column} value={column}>
            {column}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>,
    badge
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <SlidersHorizontal className="h-5 w-5" />
          Field Configuration
        </CardTitle>
        <CardDescription>Map the core fields used by the forecasting pipeline and optional regression features.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2 rounded-lg border bg-muted/30 p-4">
          <Label htmlFor="portfolio-update-mode">Portfolio update</Label>
          <Select value={portfolioUpdateMode} onValueChange={(value) => setPortfolioUpdateMode(value === "replace" ? "replace" : "merge")}>
            <SelectTrigger id="portfolio-update-mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="merge">Merge with current portfolio</SelectItem>
              <SelectItem value="replace">Replace current portfolio</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Merge updates uploaded SKU/location pairs and keeps all others. Replace retires SKU/location pairs omitted from this upload; historical run outputs remain available.
          </p>
        </div>
        {mappingSourceLabel && (
          <p className="rounded-md border border-sky-200 bg-sky-50/60 px-3 py-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
            The fields marked &ldquo;From {mappingSourceLabel}&rdquo; were set automatically from your {mappingSourceLabel} export. They
            apply to this upload only, so your saved column mappings stay as they were.
          </p>
        )}

        {hasUploadedColumns && (
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Detected Columns</div>
            <div className="flex flex-wrap gap-2">
              {uploadedColumns.map((column) => (
                <span key={column} className="rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground">
                  {column}
                </span>
              ))}
            </div>
          </div>
        )}

        <div className={`grid grid-cols-1 gap-4 ${dateColumnOptions.length > 0 ? "md:grid-cols-2 lg:grid-cols-4" : "md:grid-cols-3"}`}>
          {dateColumnOptions.length > 0 && (
            <div className={`-m-1 space-y-2 p-1 ${dateColumnMissing ? NEEDS_ATTENTION_CLASS : ""}`}>
              <Label htmlFor="date-column-name">Date column</Label>
              <Select value={dateColumnName || undefined} onValueChange={onDateColumnChange}>
                <SelectTrigger id="date-column-name" className="bg-background">
                  <SelectValue placeholder="Choose the date column" />
                </SelectTrigger>
                <SelectContent>
                  {dateColumnOptions.filter((column) => column.length > 0).map((column) => (
                    <SelectItem key={column} value={column}>
                      {column}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {dateColumnMissing && (
                <p className="text-xs text-amber-800 dark:text-amber-300">No column looks like a date. Choose the one that holds the sale date.</p>
              )}
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="date-format">Date Format</Label>
            {withBadge(<Select value={dateFormat} onValueChange={setDateFormat}>
              <SelectTrigger id="date-format">
                <SelectValue placeholder="Select date format" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="dd/mm/yyyy">DD/MM/YYYY (e.g. 23/08/2026)</SelectItem>
                <SelectItem value="mm/dd/yyyy">MM/DD/YYYY (e.g. 08/23/2026)</SelectItem>
                <SelectItem value="yyyy-mm-dd">YYYY-MM-DD (e.g. 2026-08-23)</SelectItem>
              </SelectContent>
            </Select>, fromExport)}
          </div>
          <div className="space-y-2">
            <Label htmlFor="sku-column-name">SKU column</Label>
            {hasUploadedColumns ? renderUploadedColumnSelect("sku-column-name", skuColumnName, setSkuColumnName, "Optional SKU column", false, uploadedColumns, fromExport) : (
              <Input
                id="sku-column-name"
                value={skuColumnName}
                onChange={(event) => setSkuColumnName(event.target.value)}
                placeholder="sku"
              />
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="store-column-name">Store column</Label>
            {hasUploadedColumns ? renderUploadedColumnSelect("store-column-name", storeColumnName, setStoreColumnName, "Optional store column", false, uploadedColumns, fromExport) : (
              <Input
                id="store-column-name"
                value={storeColumnName}
                onChange={(event) => setStoreColumnName(event.target.value)}
                placeholder="store"
              />
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="target-variable">Target Variable for forecast</Label>
            {hasUploadedColumns ? renderUploadedColumnSelect("target-variable", targetVariable, setTargetVariable, "Select target column", true, uploadedColumns, fromExport) : (
              <Input
                id="target-variable"
                value={targetVariable}
                onChange={(event) => setTargetVariable(event.target.value)}
                placeholder="quantity"
              />
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="on-hand-column-name">On-hand inventory column</Label>
            {hasUploadedColumns ? renderUploadedColumnSelect("on-hand-column-name", onHandColumnName, setOnHandColumnName, "Optional on-hand column") : (
              <Input
                id="on-hand-column-name"
                value={onHandColumnName}
                onChange={(event) => setOnHandColumnName(event.target.value)}
                placeholder="on_hand"
              />
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="price-column-name">Price variable name</Label>
            {hasUploadedColumns ? renderUploadedColumnSelect("price-column-name", priceColumnName, setPriceColumnName, "Select price column", true, uploadedColumns, fromExport) : (
              <Input
                id="price-column-name"
                value={priceColumnName}
                onChange={(event) => setPriceColumnName(event.target.value)}
                placeholder="price"
              />
            )}
          </div>
        </div>

        {inventorySnapshotColumns.length > 0 && (
          <div className="space-y-3 rounded-lg border bg-muted/30 p-4">
            <div>
              <h4 className="text-sm font-medium">Inventory Snapshot Mapping</h4>
              <p className="text-xs text-muted-foreground">Dedicated snapshot values take precedence over the main sales file. Store is optional; without it, the SKU value applies across stores.</p>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="inventory-sku-column-name">Snapshot SKU column</Label>
                {renderUploadedColumnSelect("inventory-sku-column-name", inventorySkuColumnName, setInventorySkuColumnName, "Select SKU column", true, inventorySnapshotColumns)}
              </div>
              <div className="space-y-2">
                <Label htmlFor="inventory-store-column-name">Snapshot store column</Label>
                {renderUploadedColumnSelect("inventory-store-column-name", inventoryStoreColumnName, setInventoryStoreColumnName, "Optional store column", false, inventorySnapshotColumns)}
              </div>
              <div className="space-y-2">
                <Label htmlFor="inventory-on-hand-column-name">Snapshot on-hand column</Label>
                {renderUploadedColumnSelect("inventory-on-hand-column-name", inventoryOnHandColumnName, setInventoryOnHandColumnName, "Select on-hand column", true, inventorySnapshotColumns)}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-3">
          <h4 className="text-sm font-medium">Regression Feature Mapping</h4>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="holiday-column-name">Holiday flag</Label>
              {hasUploadedColumns ? renderUploadedColumnSelect("holiday-column-name", holidayColumnName, setHolidayColumnName, "Optional holiday column") : (
                <Input
                  id="holiday-column-name"
                  value={holidayColumnName}
                  onChange={(event) => setHolidayColumnName(event.target.value)}
                  placeholder="isholiday"
                />
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="promotion-column-name">Promotion flag</Label>
              {hasUploadedColumns ? renderUploadedColumnSelect("promotion-column-name", promotionColumnName, setPromotionColumnName, "Optional promotion column") : (
                <Input
                  id="promotion-column-name"
                  value={promotionColumnName}
                  onChange={(event) => setPromotionColumnName(event.target.value)}
                  placeholder="promotion"
                />
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="open-status-column-name">Store open flag</Label>
              {hasUploadedColumns ? renderUploadedColumnSelect("open-status-column-name", openStatusColumnName, setOpenStatusColumnName, "Optional open-status column") : (
                <Input
                  id="open-status-column-name"
                  value={openStatusColumnName}
                  onChange={(event) => setOpenStatusColumnName(event.target.value)}
                  placeholder="isShopOpened"
                />
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
