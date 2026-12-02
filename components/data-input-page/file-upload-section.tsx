import { stockReportLabels, type StockReportProvider } from "@/lib/stock-report-guide";
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from "@/components/ui/card";
import {FileText, Upload} from "lucide-react";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Button} from "@/components/ui/button";
import {Badge} from "@/components/ui/badge";
import {Progress} from "@/components/ui/progress";
import type React from "react";
import {AccountingExportGuide, AccountingExportSummary} from "@/components/data-input-page/accounting-export-help";
import type {AccountingExportImport} from "@/components/data-input-page/use-data-input-controller";
import type {AccountingExportOptions} from "@/lib/accounting-exports";

type FileUploadSectionProps = {
    handleFileUpload: (event: React.ChangeEvent<HTMLInputElement>) => void,
    handleFileDrop: (files: File[]) => void,
    uploadedFile: File | null,
    accountingExportImport: AccountingExportImport | null,
    stockReportProvider: StockReportProvider | null,
    selectStockReportProvider: (provider: StockReportProvider | null) => void,
    updateAccountingExportOptions: (changes: AccountingExportOptions) => void,
    isProcessing: boolean,
    uploadProgress: number,
}

export const FileUploadSection = ({handleFileUpload, handleFileDrop, uploadedFile, accountingExportImport, stockReportProvider, selectStockReportProvider, updateAccountingExportOptions, isProcessing, uploadProgress}: FileUploadSectionProps) => {
    const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
        event.preventDefault()
        const files = Array.from(event.dataTransfer.files ?? [])
        if (files.length > 0) {
            handleFileDrop(files)
        }
    }

    const onDragOver = (event: React.DragEvent<HTMLDivElement>) => {
        event.preventDefault()
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    <Upload className="h-5 w-5" />
                    File Upload
                </CardTitle>
                <CardDescription>Upload the main sales history CSV for forecasting, or a sales export straight from Xero or MYOB. Recent, clean sales history only. If a CSV includes an `on_hand` column, inventory can be inferred automatically.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                <Label htmlFor="file-upload" className="cursor-pointer">
                    <div
                        className="border-2 border-dashed border-border rounded-lg p-8 text-center hover:border-primary/50 transition-colors w-full"
                        onDrop={onDrop}
                        onDragOver={onDragOver}
                    >
                    <Upload className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                    <div className="space-y-2">
                        <p className="text-sm font-medium">Drop files here or click to browse</p>
                        <p className="text-xs text-muted-foreground">Supports CSV files up to 10MB, and Xero (.csv) or MYOB (.txt) sales exports up to 50MB. Forecasting uses the most recent 2 years per SKU-location series.</p>
                    </div>
                    <Input
                        type="file"
                        className="hidden"
                        id="file-upload"
                        accept=".csv,.txt,text/csv,text/plain"
                        multiple
                        onChange={handleFileUpload}
                    />
                        <Button variant="outline" className="invisible mt-4 bg-transparent">
                            Choose Files
                        </Button>
                    </div>
                </Label>

                <AccountingExportGuide hasUpload={Boolean(uploadedFile)} />

                {uploadedFile && (
                    <div className="space-y-3">
                        <div className="flex items-center gap-3 p-3 bg-muted rounded-lg">
                            <FileText className="h-5 w-5 text-primary" />
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium truncate">{uploadedFile.name}</p>
                                <p className="text-xs text-muted-foreground">{(uploadedFile.size / 1024 / 1024).toFixed(2)} MB</p>
                            </div>
                            <Badge variant={isProcessing ? "secondary" : "default"}>
                                {isProcessing ? "Processing" : "Ready"}
                            </Badge>
                        </div>

                        {!accountingExportImport && !isProcessing && (
                            <label className="grid gap-1.5 text-sm font-medium">Stock report guide after forecasting
                                <select className="h-9 rounded-md border bg-background px-2" value={stockReportProvider || ""}
                                    onChange={event => selectStockReportProvider(event.target.value as StockReportProvider || null)}>
                                    <option value="">No automatic guide</option>
                                    {Object.entries(stockReportLabels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                                </select>
                            </label>
                        )}

                        {accountingExportImport && !isProcessing && (
                            <AccountingExportSummary summary={accountingExportImport} onOptionsChange={updateAccountingExportOptions} />
                        )}

                        {isProcessing && (
                            <div className="space-y-2">
                                <div className="flex justify-between text-sm">
                                    <span>Processing...</span>
                                    <span>{uploadProgress}%</span>
                                </div>
                                <Progress value={uploadProgress} className="h-2" />
                            </div>
                        )}
                    </div>
                )}
            </CardContent>
        </Card>
    )
}
