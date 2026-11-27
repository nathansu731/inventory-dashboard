"use client"

import { useEffect, useState } from "react"
import { AlertCircle, CheckCircle, Info } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

type DataQualityIndicatorProps = {
    uploadedFile: File | null
    isProcessing: boolean
    dateFormat: string
}

type Assessment = {
    completeness: number
    dateIssueCount: number | null
    dateValueCount: number
    rows: number
    columns: number
}

const parseCsvLine = (line: string) => {
    const values: string[] = []
    let value = ""
    let inQuotes = false

    for (let index = 0; index < line.length; index += 1) {
        const character = line[index]
        if (character === '"') {
            if (inQuotes && line[index + 1] === '"') {
                value += '"'
                index += 1
            } else {
                inQuotes = !inQuotes
            }
        } else if (character === "," && !inQuotes) {
            values.push(value.trim())
            value = ""
        } else {
            value += character
        }
    }
    values.push(value.trim())
    return values
}

const isValidDate = (value: string, format: string) => {
    const trimmed = value.trim()
    if (!trimmed) return false

    const normalizedFormat = format.toLowerCase().replace(/[^a-z]/g, "")
    const match = normalizedFormat === "yyyymmdd"
        // Keep this aligned with the forecast parser: both 2026-08-03 and
        // 2026-8-3 are valid YYYY-MM-DD values.
        ? trimmed.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/)
        : trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
    if (!match) return false

    const [year, month, day] = normalizedFormat === "yyyymmdd"
        ? [Number(match[1]), Number(match[2]), Number(match[3])]
        : normalizedFormat === "mmddyyyy"
            ? [Number(match[3]), Number(match[1]), Number(match[2])]
            : [Number(match[3]), Number(match[2]), Number(match[1])]
    const date = new Date(Date.UTC(year, month - 1, day))

    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

const dateFormatLabel = (format: string) => {
    if (format === "yyyy-mm-dd") return "YYYY-MM-DD"
    if (format === "mm/dd/yyyy") return "MM/DD/YYYY"
    return "DD/MM/YYYY"
}

const isDateHeader = (header: string) => header.trim().toLowerCase().replace(/[^a-z0-9]/g, "") === "date"

export const DataQualityIndicator = ({ uploadedFile, isProcessing, dateFormat }: DataQualityIndicatorProps) => {
    const [assessment, setAssessment] = useState<Assessment | null>(null)

    useEffect(() => {
        let cancelled = false
        setAssessment(null)
        if (!uploadedFile) return

        void uploadedFile.text().then((raw) => {
            if (cancelled) return
            const lines = raw.split(/\r?\n/).filter((line) => line.trim())
            const headers = parseCsvLine(lines[0] ?? "")
            const rows = lines.slice(1).map(parseCsvLine)
            const expectedCells = rows.length * headers.length
            const populatedCells = rows.reduce(
                (total, row) => total + headers.reduce((count, _, index) => count + (row[index]?.trim() ? 1 : 0), 0),
                0,
            )
            // Match the same explicit `date` header required by the forecast
            // pipeline. A broad match can accidentally choose `day` or
            // `weekday`, then report every otherwise-valid row as invalid.
            const dateIndex = headers.findIndex(isDateHeader)
            const dateIssueCount = dateIndex < 0
                ? null
                : rows.reduce((count, row) => count + (!isValidDate(row[dateIndex] ?? "", dateFormat) ? 1 : 0), 0)

            setAssessment({
                completeness: expectedCells > 0 ? (populatedCells / expectedCells) * 100 : 0,
                dateIssueCount,
                dateValueCount: dateIndex < 0 ? 0 : rows.length,
                rows: rows.length,
                columns: headers.length,
            })
        })

        return () => {
            cancelled = true
        }
    }, [dateFormat, uploadedFile])

    if (!uploadedFile || isProcessing) return null

    return (
        <Card className="mt-6">
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    <CheckCircle className="h-5 w-5 text-green-500" />
                    Data Quality Assessment
                </CardTitle>
                <CardDescription>Checks calculated from the uploaded CSV before forecasting</CardDescription>
            </CardHeader>
            <CardContent>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    <div className="flex items-center gap-3 rounded-lg bg-green-50 p-4 dark:bg-green-950/20">
                        <CheckCircle className="h-5 w-5 text-green-500" />
                        <div>
                            <p className="text-sm font-medium">Data Completeness</p>
                            <p className="text-xs text-muted-foreground">
                                {assessment ? `${assessment.completeness.toFixed(1)}% populated cells` : "Checking uploaded file..."}
                            </p>
                        </div>
                    </div>
                    <div className={`flex items-center gap-3 rounded-lg p-4 ${assessment?.dateIssueCount === 0 ? "bg-green-50 dark:bg-green-950/20" : "bg-yellow-50 dark:bg-yellow-950/20"}`}>
                        {assessment?.dateIssueCount === 0 ? <CheckCircle className="h-5 w-5 text-green-500" /> : <AlertCircle className="h-5 w-5 text-yellow-500" />}
                        <div>
                            <p className="text-sm font-medium">Date Consistency</p>
                            <p className="text-xs text-muted-foreground">
                                {!assessment ? "Checking uploaded file..." : assessment.dateIssueCount === null ? "No date field detected" : assessment.dateIssueCount === 0 ? `All ${assessment.dateValueCount.toLocaleString()} date values match ${dateFormatLabel(dateFormat)}` : `${assessment.dateIssueCount} invalid or incorrectly formatted date value${assessment.dateIssueCount === 1 ? "" : "s"}`}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-3 rounded-lg bg-blue-50 p-4 dark:bg-blue-950/20">
                        <Info className="h-5 w-5 text-blue-500" />
                        <div>
                            <p className="text-sm font-medium">Data Shape</p>
                            <p className="text-xs text-muted-foreground">
                                {assessment ? `${assessment.rows.toLocaleString()} rows, ${assessment.columns} columns` : "Checking uploaded file..."}
                            </p>
                        </div>
                    </div>
                </div>
            </CardContent>
        </Card>
    )
}
