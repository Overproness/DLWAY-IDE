//! Scoring a table with an ONNX model (docs/native-port/08 step 1): the features are read from the engine in Arrow
//! batches, run through the model in batches, and the predictions written to a new engine table, so no row passes
//! through the page. The output columns follow the portable runner's `predict.py`: `prediction`, and for a
//! classification one `p_<class>` column per class.

use std::path::Path;
use std::time::Instant;

use duckdb::arrow::array::{Array, Float32Array};
use duckdb::types::Value;
use duckdb::Connection;
use ort::session::Session;
use ort::value::TensorRef;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Device {
    /// The GPU when there is one that works, else the CPU.
    #[default]
    Auto,
    Gpu,
    Cpu,
}

pub struct Scorer {
    session: Session,
    input: String,
    output: String,
    /// Where it runs: "directml" or "cpu".
    pub provider: &'static str,
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

impl Scorer {
    /// Opens a model. `Auto` tries the GPU (DirectML on Windows) and falls back to the CPU; `Gpu` fails without one.
    pub fn open(model: &Path, device: Device) -> Result<Scorer, String> {
        let gpu_first = device != Device::Cpu && cfg!(windows);
        let mut tried = None;
        if gpu_first {
            match Self::build(model, true) {
                Ok(scorer) => return Ok(scorer),
                Err(error) if device == Device::Gpu => return Err(format!("The model could not run on the GPU: {error}")),
                Err(error) => tried = Some(error),
            }
        } else if device == Device::Gpu {
            return Err("Running on the GPU needs Windows (DirectML) for now.".to_string());
        }
        Self::build(model, false).map_err(|error| match tried {
            Some(gpu) => format!("{error} (GPU: {gpu})"),
            None => error,
        })
    }

    fn build(model: &Path, gpu: bool) -> Result<Scorer, String> {
        let builder = Session::builder().map_err(text)?;
        let mut builder = if gpu {
            // DirectML wants no memory patterns and one operator at a time.
            builder
                .with_memory_pattern(false)
                .map_err(text)?
                .with_parallel_execution(false)
                .map_err(text)?
                .with_execution_providers([ort::ep::DirectML::default().build().error_on_failure()])
                .map_err(text)?
        } else {
            builder
        };
        let session = builder.commit_from_file(model).map_err(|e| format!("The model could not be opened: {e}"))?;
        let input = session.inputs().first().ok_or("The model has no input.")?.name().to_string();
        let output = session.outputs().first().ok_or("The model has no output.")?.name().to_string();
        Ok(Scorer { session, input, output, provider: if gpu { "directml" } else { "cpu" } })
    }

    /// The model's input and output names.
    pub fn names(&self) -> (Vec<String>, Vec<String>) {
        (self.session.inputs().iter().map(|i| i.name().to_string()).collect(), self.session.outputs().iter().map(|o| o.name().to_string()).collect())
    }

    /// Runs `rows` rows of `width` features (row-major) and returns the first output, row-major, with its width.
    pub fn run(&mut self, x: &[f32], rows: usize, width: usize) -> Result<(Vec<f32>, usize), String> {
        let tensor = TensorRef::from_array_view(([rows, width], x)).map_err(text)?;
        let outputs = self.session.run(ort::inputs![self.input.as_str() => tensor]).map_err(|e| format!("The model failed on a batch: {e}"))?;
        let (shape, values) = outputs[self.output.as_str()].try_extract_tensor::<f32>().map_err(|e| format!("The model's output is not a table of numbers: {e}"))?;
        let out_width = if shape.len() <= 1 { 1 } else { shape[1..].iter().product::<i64>().max(1) as usize };
        if values.len() != rows * out_width {
            return Err(format!("The model returned {} values for {rows} rows.", values.len()));
        }
        Ok((values.to_vec(), out_width))
    }
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoreSpec {
    /// The rows to score: a query the engine runs (`SELECT … FROM …`).
    pub sql: String,
    /// The feature columns, in the order the model takes them.
    pub features: Vec<String>,
    /// The engine table the predictions are written to (replaced if it exists).
    pub table: String,
    /// `classification`, `binary` or `regression` (the run's `ir.data.task`).
    pub task: String,
    #[serde(default)]
    pub classes: Vec<String>,
    #[serde(default)]
    pub batch_size: Option<usize>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoreResult {
    pub rows: u64,
    pub table: String,
    pub columns: Vec<String>,
    pub provider: &'static str,
    pub millis: u64,
}

fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// The output columns for a task, as `predict.py` writes them.
pub fn output_columns(task: &str, classes: &[String]) -> Result<Vec<(String, &'static str)>, String> {
    let mut columns = vec![("row_index".to_string(), "BIGINT")];
    match task {
        "regression" => columns.push(("prediction".into(), "DOUBLE")),
        "binary" => {
            if classes.len() != 2 {
                return Err("A binary model needs its two class names.".into());
            }
            columns.push(("prediction".into(), "VARCHAR"));
            columns.push((format!("p_{}", classes[1]), "DOUBLE"));
            columns.push((format!("p_{}", classes[0]), "DOUBLE"));
        }
        _ => {
            if classes.is_empty() {
                return Err("A classification model needs its class names.".into());
            }
            columns.push(("prediction".into(), "VARCHAR"));
            for class in classes {
                columns.push((format!("p_{class}"), "DOUBLE"));
            }
        }
    }
    Ok(columns)
}

/// One output row (after `row_index`) from the model's outputs for that row.
fn prediction_row(task: &str, classes: &[String], y: &[f32]) -> Vec<Value> {
    match task {
        "regression" => vec![Value::Double(y[0] as f64)],
        "binary" => {
            let p = y[0] as f64;
            vec![Value::Text(classes[usize::from(p > 0.5)].clone()), Value::Double(p), Value::Double(1.0 - p)]
        }
        _ => {
            let best = y.iter().enumerate().fold(0, |best, (i, v)| if *v > y[best] { i } else { best });
            let mut row = vec![Value::Text(classes.get(best).cloned().unwrap_or_default())];
            row.extend(y.iter().take(classes.len()).map(|v| Value::Double(*v as f64)));
            row
        }
    }
}

/// Scores `spec.sql` with `scorer` on an engine connection (`rewrite` turns the Studio's file names into paths).
pub fn score_table(connection: &Connection, rewrite: &dyn Fn(&str) -> String, scorer: &mut Scorer, spec: &ScoreSpec) -> Result<ScoreResult, String> {
    let started = Instant::now();
    if spec.features.is_empty() {
        return Err("Name the feature columns the model takes.".into());
    }
    let columns = output_columns(&spec.task, &spec.classes)?;
    let width = spec.features.len();
    let batch = spec.batch_size.unwrap_or(65_536).clamp(1, 1 << 20);

    let select = spec.features.iter().map(|f| format!("CAST({} AS FLOAT)", quoted(f))).collect::<Vec<_>>().join(", ");
    let sql = format!("SELECT {select} FROM ({}) AS dlway_rows", rewrite(spec.sql.trim().trim_end_matches(';')));
    let definition = columns.iter().map(|(name, kind)| format!("{} {kind}", quoted(name))).collect::<Vec<_>>().join(", ");
    connection.execute_batch(&format!("CREATE OR REPLACE TABLE {} ({definition})", quoted(&spec.table))).map_err(text)?;

    let mut statement = connection.prepare(&sql).map_err(text)?;
    let batches = statement.query_arrow([]).map_err(text)?;
    // The predictions go in through a second connection, so appending never disturbs the result being read.
    let writer = connection.try_clone().map_err(text)?;
    let mut appender = writer.appender(&spec.table).map_err(text)?;
    let mut pending: Vec<f32> = Vec::with_capacity(batch * width);
    let mut row_index: i64 = 0;

    let mut flush = |pending: &mut Vec<f32>, row_index: &mut i64, appender: &mut duckdb::Appender<'_>| -> Result<(), String> {
        if pending.is_empty() {
            return Ok(());
        }
        let rows = pending.len() / width;
        let (y, out_width) = scorer.run(pending, rows, width)?;
        for r in 0..rows {
            let mut row = vec![Value::BigInt(*row_index)];
            row.extend(prediction_row(&spec.task, &spec.classes, &y[r * out_width..(r + 1) * out_width]));
            appender.append_row(duckdb::appender_params_from_iter(row)).map_err(text)?;
            *row_index += 1;
        }
        pending.clear();
        Ok(())
    };

    for record in batches {
        let arrays: Vec<&Float32Array> = (0..width)
            .map(|i| record.column(i).as_any().downcast_ref::<Float32Array>().ok_or("A feature column is not numeric."))
            .collect::<Result<_, _>>()?;
        for r in 0..record.num_rows() {
            for array in &arrays {
                pending.push(if array.is_null(r) { f32::NAN } else { array.value(r) });
            }
            if pending.len() == batch * width {
                flush(&mut pending, &mut row_index, &mut appender)?;
            }
        }
    }
    flush(&mut pending, &mut row_index, &mut appender)?;
    appender.flush().map_err(text)?;
    Ok(ScoreResult {
        rows: row_index as u64,
        table: spec.table.clone(),
        columns: columns.into_iter().map(|(name, _)| name).collect(),
        provider: scorer.provider,
        millis: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_columns_follow_the_runner() {
        let classes = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        let names: Vec<String> = output_columns("classification", &classes).unwrap().into_iter().map(|c| c.0).collect();
        assert_eq!(names, ["row_index", "prediction", "p_a", "p_b", "p_c"]);
        let binary: Vec<String> = output_columns("binary", &classes[..2]).unwrap().into_iter().map(|c| c.0).collect();
        assert_eq!(binary, ["row_index", "prediction", "p_b", "p_a"]);
        assert!(output_columns("classification", &[]).is_err());
        assert_eq!(output_columns("regression", &[]).unwrap().len(), 2);
    }

    #[test]
    fn a_row_takes_the_largest_output_as_its_class() {
        let classes = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        let row = prediction_row("classification", &classes, &[0.1, 2.0, -1.0]);
        assert_eq!(row[0], Value::Text("b".into()));
        assert_eq!(row.len(), 4);
        let binary = prediction_row("binary", &classes[..2], &[0.8]);
        assert_eq!(binary[0], Value::Text("b".into()));
        assert_eq!(binary[2], Value::Double(1.0 - 0.8f32 as f64));
    }
}
