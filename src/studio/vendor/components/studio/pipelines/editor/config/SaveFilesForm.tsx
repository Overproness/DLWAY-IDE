"use client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import type { SaveFilesAdapterConfig } from "@/lib/pipelines/adapters/saveFilesAdapter";
import { TABLE_FORMATS } from "@/lib/export/formats";
import { parseFolderPath } from "@/lib/pipelines/portability/folderPath";

const FieldLabel = ({ children, htmlFor }: { children: string; htmlFor?: string }) => (
  <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
  </Label>
);

export function SaveFilesForm({ config, connectedPorts, update, bucket }: { config: SaveFilesAdapterConfig; connectedPorts: string[]; update: (config: SaveFilesAdapterConfig) => void; /** The files go to a cloud bucket: the destination fields are the caller's. */ bucket?: boolean }) {
  // a bucket step has no project folder (its config has none): only the project-folder form checks one
  const folder = bucket ? null : parseFolderPath(config.folder ?? "");
  const problem = !folder ? null : !folder.ok ? folder.message : folder.segments.length === 0 ? "Give a folder inside the project folder, such as pipeline-output." : null;

  return (
    <>
      {!bucket && (
        <>
      <p className="text-xs text-muted-foreground">
        Writes what is connected into a folder inside your project&rsquo;s folder on disk. It needs the project folder open (Code view &rsaquo; Open Folder) and the browser&rsquo;s permission to write to it; if
        either is missing the step fails and says so.
      </p>

      <div className="space-y-1.5">
        <FieldLabel htmlFor="save-folder">Folder</FieldLabel>
        <Input id="save-folder" value={config.folder} onChange={(e) => update({ ...config, folder: e.target.value })} placeholder="pipeline-output" className="h-8 text-xs" maxLength={400} />
        {problem ? <p className="text-[11px] text-destructive">{problem}</p> : <p className="text-[10px] text-muted-foreground">Relative to the project folder. Created if it doesn&rsquo;t exist. It can&rsquo;t leave the project folder or use .git or .dlway.</p>}
      </div>

      <div className="space-y-1.5">
        <FieldLabel htmlFor="save-existing">If a file with the same name is already there</FieldLabel>
        <select id="save-existing" className={`${hubSelectClass} w-full`} value={config.onExisting} onChange={(e) => update({ ...config, onExisting: e.target.value as SaveFilesAdapterConfig["onExisting"] })}>
          <option value="rename">Keep it, add a number to the new file</option>
          <option value="replace">Replace it</option>
          <option value="fail">Stop the run</option>
          <option value="append">Add to it (CSV, JSON lines and Excel files)</option>
        </select>
      </div>
        </>
      )}

      {(connectedPorts.includes("data") || connectedPorts.length === 0) && (
        <div className="space-y-1.5">
          <FieldLabel htmlFor="save-format">A dataset is saved as</FieldLabel>
          <select id="save-format" className={`${hubSelectClass} w-full`} value={config.dataFormat} onChange={(e) => update({ ...config, dataFormat: e.target.value as SaveFilesAdapterConfig["dataFormat"] })}>
            <option value="original">The file it is stored as</option>
            {TABLE_FORMATS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
            <option value="docx">A Word document, filled into a template</option>
            <option value="pptx">A PowerPoint presentation, filled into a template</option>
          </select>
        </div>
      )}

      {(config.dataFormat === "docx" || config.dataFormat === "pptx") && (
        <fieldset className="space-y-1.5 rounded border border-border/60 p-2">
          <legend className="px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Template</legend>
          <label className="space-y-1 text-xs">
            <span>Template file in the project folder</span>
            <Input className="h-8 text-xs" aria-label="Document template" value={config.document?.template ?? ""} placeholder={`templates/report.${config.dataFormat}`} onChange={(e) => update({ ...config, document: { ...config.document, template: e.target.value } })} />
          </label>
          <p className="text-[10px] text-muted-foreground">{"{{name}}"} in the template is replaced by a value; a table row holding {"{{row.column}}"} is repeated for each row of the dataset.</p>
        </fieldset>
      )}

      {config.dataFormat === "csv" && (
        <fieldset className="space-y-1.5 rounded border border-border/60 p-2">
          <legend className="px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">CSV options</legend>
          <div className="grid grid-cols-2 gap-1.5 text-xs">
            <label className="space-y-1">
              <span>Separator</span>
              <select className={`${hubSelectClass} w-full`} aria-label="Separator" value={config.csv?.delimiter ?? ","} onChange={(e) => update({ ...config, csv: { ...config.csv, delimiter: e.target.value as ",", } })}>
                <option value=",">Comma</option>
                <option value=";">Semicolon</option>
                <option value={"\t"}>Tab</option>
                <option value="|">Pipe</option>
              </select>
            </label>
            <label className="space-y-1">
              <span>Quote</span>
              <select className={`${hubSelectClass} w-full`} aria-label="Quote" value={config.csv?.quote ?? "minimal"} onChange={(e) => update({ ...config, csv: { ...config.csv, quote: e.target.value as "minimal" } })}>
                <option value="minimal">Only where needed</option>
                <option value="all">Every field</option>
                <option value="non-numeric">Text, not numbers</option>
                <option value="none">Never</option>
              </select>
            </label>
            <label className="space-y-1">
              <span>Line ending</span>
              <select className={`${hubSelectClass} w-full`} aria-label="Line ending" value={config.csv?.lineEnding ?? "lf"} onChange={(e) => update({ ...config, csv: { ...config.csv, lineEnding: e.target.value as "lf" } })}>
                <option value="lf">LF (Linux, Mac)</option>
                <option value="crlf">CRLF (Windows)</option>
              </select>
            </label>
            <label className="space-y-1">
              <span>Decimal separator</span>
              <select className={`${hubSelectClass} w-full`} aria-label="Decimal separator" value={config.csv?.decimalSeparator ?? "."} onChange={(e) => update({ ...config, csv: { ...config.csv, decimalSeparator: e.target.value as "." } })}>
                <option value=".">Point (1.5)</option>
                <option value=",">Comma (1,5)</option>
              </select>
            </label>
            <label className="space-y-1">
              <span>Empty cells as</span>
              <Input className="h-8 text-xs" aria-label="Empty cells as" value={config.csv?.nullText ?? ""} placeholder="(nothing)" onChange={(e) => update({ ...config, csv: { ...config.csv, nullText: e.target.value } })} />
            </label>
            <label className="space-y-1">
              <span>Dates as</span>
              <Input className="h-8 text-xs" aria-label="Dates as" value={config.csv?.dateFormat ?? ""} placeholder="YYYY-MM-DD" onChange={(e) => update({ ...config, csv: { ...config.csv, dateFormat: e.target.value || undefined } })} />
            </label>
          </div>
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" checked={config.csv?.header !== false} onChange={(e) => update({ ...config, csv: { ...config.csv, header: e.target.checked } })} /> Write the column names
          </label>
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" checked={!!config.csv?.bom} onChange={(e) => update({ ...config, csv: { ...config.csv, bom: e.target.checked } })} /> UTF-8 with a byte-order mark (so Excel reads accents)
          </label>
        </fieldset>
      )}

      {["xlsx", "xls", "xlsb", "xlsm", "ods"].includes(config.dataFormat) && (
        <fieldset className="space-y-1.5 rounded border border-border/60 p-2">
          <legend className="px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Workbook options</legend>
          <div className="grid grid-cols-2 gap-1.5 text-xs">
            <label className="space-y-1">
              <span>Sheet name</span>
              <Input className="h-8 text-xs" aria-label="Sheet name" maxLength={31} value={config.excel?.sheetName ?? ""} placeholder="Sheet1" onChange={(e) => update({ ...config, excel: { ...config.excel, sheetName: e.target.value || undefined } })} />
            </label>
            <label className="space-y-1">
              <span>Start cell</span>
              <Input className="h-8 text-xs" aria-label="Start cell" value={config.excel?.startCell ?? ""} placeholder="A1" onChange={(e) => update({ ...config, excel: { ...config.excel, startCell: e.target.value || undefined } })} />
            </label>
          </div>
          {config.dataFormat === "xlsx" && (
            <>
              <label className="space-y-1 text-xs">
                <span>Template (a workbook in the project folder, whose look is kept)</span>
                <Input className="h-8 text-xs" aria-label="Template" value={config.excel?.template ?? ""} placeholder="templates/branded.xlsx" onChange={(e) => update({ ...config, excel: { ...config.excel, template: e.target.value || undefined } })} />
              </label>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!!config.excel?.freezeHeader} onChange={(e) => update({ ...config, excel: { ...config.excel, freezeHeader: e.target.checked } })} /> Freeze the header row
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!!config.excel?.autofilter} onChange={(e) => update({ ...config, excel: { ...config.excel, autofilter: e.target.checked } })} /> Filter buttons
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!!config.excel?.autoSize} onChange={(e) => update({ ...config, excel: { ...config.excel, autoSize: e.target.checked } })} /> Fit column widths
                </label>
              </div>
              {config.onExisting === "append" && (
                <label className="space-y-1 text-xs">
                  <span>When the workbook is there</span>
                  <select className={`${hubSelectClass} w-full`} aria-label="Sheet mode" value={config.excel?.sheetMode ?? "add"} onChange={(e) => update({ ...config, excel: { ...config.excel, sheetMode: e.target.value as "add" } })}>
                    <option value="add">Add a new sheet</option>
                    <option value="replace">Write the sheet of that name again</option>
                    <option value="append-rows">Add the rows under the last row of that sheet</option>
                  </select>
                </label>
              )}
            </>
          )}
        </fieldset>
      )}

      {config.dataFormat !== "original" && (
        <div className="grid grid-cols-2 gap-1.5 text-xs">
          <label className="space-y-1">
            <span>Folders by (Hive style)</span>
            <Input className="h-8 text-xs" aria-label="Folders by" value={(config.partitionBy ?? []).join(", ")} placeholder="order_date:year, order_date:month" onChange={(e) => update({ ...config, partitionBy: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
          </label>
          <label className="space-y-1">
            <span>A file for each value of</span>
            <Input className="h-8 text-xs" aria-label="A file for each value of" value={config.fileNameFrom ?? ""} placeholder="region" onChange={(e) => update({ ...config, fileNameFrom: e.target.value || undefined })} />
          </label>
          <label className="col-span-2 space-y-1">
            <span>Sensitivity label put in the files</span>
            <Input className="h-8 text-xs" aria-label="Sensitivity label" value={config.label ?? ""} placeholder="Confidential" onChange={(e) => update({ ...config, label: e.target.value || undefined })} />
          </label>
        </div>
      )}

      <p className="text-[10px] text-muted-foreground">
        A dataset is saved as one file; an export&rsquo;s files go into a folder named after it; a model as a .dlway-model.json file; metrics as a .metrics.json file. Connect any of them, none is required, but at least
        one is.
      </p>
    </>
  );
}
