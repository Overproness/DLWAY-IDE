//! `dlway`, the command line: see `dlway_lib::application::portable_cli`.
fn main() {
    std::process::exit(dlway_lib::application::portable_cli::run(std::env::args().skip(1).collect()));
}
