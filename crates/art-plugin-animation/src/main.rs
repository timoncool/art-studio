fn main() -> std::io::Result<()> {
    art_plugin_animation::serve(std::io::stdin().lock(), std::io::stdout().lock())
}
