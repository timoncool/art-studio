use crate::schedule::AudioFeatures;

pub(crate) const MAX_SOURCE_BYTES: usize = 1024;
const MAX_INSTRUCTIONS: usize = 128;
const MAX_DEPTH: usize = 16;

#[cfg(test)]
std::thread_local! {
    pub(crate) static PARSE_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

type FormulaResult<T> = Result<T, String>;

pub(crate) struct Inputs<'a> {
    pub frame: u32,
    pub t: f64,
    pub start_frame: u32,
    pub end_frame: u32,
    pub start_value: f64,
    pub end_value: f64,
    pub audio: Option<&'a AudioFeatures>,
}

#[derive(Clone, Copy)]
enum Variable {
    Frame,
    Time,
    StartFrame,
    EndFrame,
    StartValue,
    EndValue,
    Bpm,
    Beat,
    Volume,
    Pitch,
}

impl Variable {
    fn parse(name: &str) -> FormulaResult<Self> {
        Ok(match name {
            "frame" => Self::Frame,
            "t" => Self::Time,
            "start_frame" => Self::StartFrame,
            "end_frame" => Self::EndFrame,
            "start_value" => Self::StartValue,
            "end_value" => Self::EndValue,
            "bpm" => Self::Bpm,
            "beat" => Self::Beat,
            "volume" => Self::Volume,
            "pitch" => Self::Pitch,
            _ => return Err(format!("unknown name {name:?}")),
        })
    }

    fn value(self, inputs: &Inputs<'_>) -> FormulaResult<f64> {
        let audio = || {
            inputs
                .audio
                .ok_or_else(|| "missing audio features".to_owned())
        };
        let (value, feature) = match self {
            Self::Frame => return Ok(f64::from(inputs.frame)),
            Self::Time => return Ok(inputs.t),
            Self::StartFrame => return Ok(f64::from(inputs.start_frame)),
            Self::EndFrame => return Ok(f64::from(inputs.end_frame)),
            Self::StartValue => return Ok(inputs.start_value),
            Self::EndValue => return Ok(inputs.end_value),
            Self::Bpm => (audio()?.bpm, "bpm"),
            Self::Beat => (audio()?.beat.map(|beat| f64::from(u8::from(beat))), "beat"),
            Self::Volume => (audio()?.volume, "volume"),
            Self::Pitch => (audio()?.pitch, "pitch"),
        };
        value.ok_or_else(|| format!("missing audio measurement for {feature}"))
    }
}

#[derive(Clone, Copy)]
enum Operator {
    Add,
    Subtract,
    Multiply,
    Divide,
}

impl Operator {
    fn apply(self, left: f64, right: f64) -> FormulaResult<f64> {
        Ok(match self {
            Self::Add => left + right,
            Self::Subtract => left - right,
            Self::Multiply => left * right,
            Self::Divide if right == 0.0 => return Err("division by zero".into()),
            Self::Divide => left / right,
        })
    }
}

#[derive(Clone, Copy)]
enum Instruction {
    Number(f64),
    Read(Variable),
    Negate,
    Binary(Operator),
}

pub(crate) struct Formula(Vec<Instruction>);

impl Formula {
    pub(crate) fn parse(source: &str) -> FormulaResult<Self> {
        #[cfg(test)]
        PARSE_COUNT.with(|count| count.set(count.get() + 1));
        if source.len() > MAX_SOURCE_BYTES {
            return Err(format!("expression exceeds {MAX_SOURCE_BYTES} bytes"));
        }
        let mut parser = Parser {
            remaining: source,
            instructions: Vec::new(),
        };
        parser.expression(1, 0)?;
        if parser.peek().is_some() {
            return Err("unexpected text after expression".into());
        }
        Ok(Self(parser.instructions))
    }

    pub(crate) fn evaluate(&self, inputs: &Inputs<'_>) -> FormulaResult<f64> {
        let mut stack: Vec<f64> = Vec::new();
        // The parser emits postfix instructions only after all their operands.
        for instruction in &self.0 {
            let value = match *instruction {
                Instruction::Number(value) => value,
                Instruction::Read(variable) => variable.value(inputs)?,
                Instruction::Negate => -stack.pop().expect("unary operand"),
                Instruction::Binary(operator) => {
                    let right = stack.pop().expect("right operand");
                    let left = stack.pop().expect("left operand");
                    operator.apply(left, right)?
                }
            };
            if !value.is_finite() {
                return Err("expression produced a non-finite value".into());
            }
            stack.push(value);
        }
        Ok(stack.pop().expect("expression result"))
    }
}

struct Parser<'a> {
    remaining: &'a str,
    instructions: Vec<Instruction>,
}

impl Parser<'_> {
    fn peek(&mut self) -> Option<u8> {
        self.remaining = self
            .remaining
            .trim_start_matches(|ch: char| ch.is_ascii_whitespace());
        self.remaining.as_bytes().first().copied()
    }

    fn emit(&mut self, instruction: Instruction) -> FormulaResult<()> {
        if self.instructions.len() == MAX_INSTRUCTIONS {
            return Err(format!("expression exceeds {MAX_INSTRUCTIONS} instructions"));
        }
        self.instructions.push(instruction);
        Ok(())
    }

    fn expression(&mut self, minimum_precedence: u8, depth: usize) -> FormulaResult<()> {
        self.operand(depth)?;
        loop {
            let (operator, precedence) = match self.peek() {
                Some(b'+') => (Operator::Add, 1),
                Some(b'-') => (Operator::Subtract, 1),
                Some(b'*') => (Operator::Multiply, 2),
                Some(b'/') => (Operator::Divide, 2),
                _ => break,
            };
            if precedence < minimum_precedence {
                break;
            }
            self.remaining = &self.remaining[1..];
            self.expression(precedence + 1, depth)?;
            self.emit(Instruction::Binary(operator))?;
        }
        Ok(())
    }

    fn operand(&mut self, depth: usize) -> FormulaResult<()> {
        if depth > MAX_DEPTH {
            return Err(format!("expression exceeds nesting depth {MAX_DEPTH}"));
        }
        match self.peek() {
            Some(sign @ (b'+' | b'-')) => {
                self.remaining = &self.remaining[1..];
                self.operand(depth + 1)?;
                if sign == b'-' {
                    self.emit(Instruction::Negate)?;
                }
                Ok(())
            }
            Some(b'(') => {
                self.remaining = &self.remaining[1..];
                self.expression(1, depth + 1)?;
                if self.peek() != Some(b')') {
                    return Err("expected a closing parenthesis".into());
                }
                self.remaining = &self.remaining[1..];
                Ok(())
            }
            Some(b'0'..=b'9' | b'.') => self.number(),
            Some(b'a'..=b'z' | b'A'..=b'Z' | b'_') => {
                let length = self
                    .remaining
                    .bytes()
                    .take_while(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
                    .count();
                let (name, remaining) = self.remaining.split_at(length);
                self.remaining = remaining;
                self.emit(Instruction::Read(Variable::parse(name)?))
            }
            _ => Err("expected a number, variable, or parenthesized expression".into()),
        }
    }

    fn number(&mut self) -> FormulaResult<()> {
        let source = self.remaining;
        let mut bytes = source.bytes().peekable();
        while bytes
            .next_if(|byte| byte.is_ascii_digit() || *byte == b'.')
            .is_some()
        {}
        if bytes.next_if(|byte| matches!(*byte, b'e' | b'E')).is_some() {
            bytes.next_if(|byte| matches!(*byte, b'+' | b'-'));
            while bytes.next_if(u8::is_ascii_digit).is_some() {}
        }
        let (number, remaining) = source.split_at(source.len() - bytes.count());
        let value = number
            .parse::<f64>()
            .ok()
            .filter(|value| value.is_finite())
            .ok_or_else(|| "expected a finite numeric literal".to_owned())?;
        self.remaining = remaining;
        self.emit(Instruction::Number(value))
    }
}
