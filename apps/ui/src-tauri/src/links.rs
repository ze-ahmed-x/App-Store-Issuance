//! Byte-level links to the weighing indicator and the label printer. What the
//! bytes mean is decided in `packages/core`.

use std::{
    io::{self, Read, Write},
    net::{Shutdown, TcpStream, ToSocketAddrs},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use crate::store::Result;

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Connection {
    /// A network printer, or a serial-to-network converter on the indicator.
    Tcp { host: String, port: u16 },
    Serial { path: String, baud: u32, data_bits: u8, parity: Parity, stop_bits: u8 },
    /// A printer installed in Windows, addressed by its name and sent raw bytes.
    WindowsPrinter { name: String },
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Parity {
    None,
    Even,
    Odd,
}

trait Duplex: Read + Write + Send {
    /// Lets the last bytes leave before the link is dropped.
    fn finish(&mut self) {}
}

impl Duplex for TcpStream {
    fn finish(&mut self) {
        // Closing at once can discard data the printer has not taken yet.
        let _ = self.shutdown(Shutdown::Write);
        let _ = self.set_read_timeout(Some(Duration::from_millis(300)));
        let mut sink = [0u8; 256];
        while matches!(self.read(&mut sink), Ok(n) if n > 0) {}
    }
}

#[cfg(desktop)]
impl Duplex for Box<dyn serialport::SerialPort> {}

fn open(conn: &Connection, read_timeout: Duration) -> Result<Box<dyn Duplex>> {
    match conn {
        Connection::Tcp { host, port } => {
            let name = format!("{host}:{port}");
            let addresses = (host.as_str(), *port)
                .to_socket_addrs()
                .map_err(|_| format!("{host} was not found on the network"))?;
            let mut last = String::from("no address");
            for address in addresses {
                match TcpStream::connect_timeout(&address, Duration::from_secs(4)) {
                    Ok(s) => {
                        let ready = s
                            .set_read_timeout(Some(read_timeout))
                            .and_then(|()| s.set_write_timeout(Some(Duration::from_secs(10))))
                            .and_then(|()| s.set_nodelay(true));
                        return match ready {
                            Ok(()) => Ok(Box::new(s)),
                            Err(e) => Err(format!("Cannot use {name}: {e}")),
                        };
                    }
                    Err(e) => last = plain(&e),
                }
            }
            Err(format!("Cannot connect to {name}: {last}"))
        }
        #[cfg(desktop)]
        Connection::Serial { path, baud, data_bits, parity, stop_bits } => {
            use serialport::{DataBits, FlowControl, StopBits};
            let port = serialport::new(path, *baud)
                .data_bits(if *data_bits == 7 { DataBits::Seven } else { DataBits::Eight })
                .parity(match parity {
                    Parity::None => serialport::Parity::None,
                    Parity::Even => serialport::Parity::Even,
                    Parity::Odd => serialport::Parity::Odd,
                })
                .stop_bits(if *stop_bits == 2 { StopBits::Two } else { StopBits::One })
                .flow_control(FlowControl::None)
                .timeout(read_timeout)
                .open()
                .map_err(|e| format!("Cannot open {path}: {e}"))?;
            Ok(Box::new(port))
        }
        #[cfg(not(desktop))]
        Connection::Serial { .. } => Err("COM ports are only available on a PC. Use the network connection.".into()),
        Connection::WindowsPrinter { .. } => Err("A Windows printer can only be used for printing".into()),
    }
}

fn plain(e: &io::Error) -> String {
    match e.kind() {
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => "no answer".into(),
        io::ErrorKind::ConnectionRefused => "connection refused".into(),
        _ => e.to_string(),
    }
}

/// Sends bytes and collects whatever comes back within `reply_ms`.
pub fn exchange(conn: &Connection, bytes: &[u8], reply_ms: u64) -> Result<Vec<u8>> {
    #[cfg(windows)]
    if let Connection::WindowsPrinter { name } = conn {
        return spooler::print_raw(name, bytes).map(|()| Vec::new());
    }
    let mut link = open(conn, Duration::from_millis(reply_ms.clamp(50, 1000)))?;
    link.write_all(bytes)
        .and_then(|()| link.flush())
        .map_err(|e| format!("The printer stopped taking data: {}", plain(&e)))?;
    let mut reply = Vec::new();
    if reply_ms > 0 {
        let until = Instant::now() + Duration::from_millis(reply_ms);
        let mut buf = [0u8; 256];
        while Instant::now() < until && reply.len() < 1024 {
            match link.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => reply.extend_from_slice(&buf[..n]),
                // Silence after some bytes means the answer is complete.
                Err(_) if !reply.is_empty() => break,
                Err(e) if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock) => {}
                Err(_) => break,
            }
        }
    }
    link.finish();
    Ok(reply)
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ScaleEvent {
    Connected,
    Disconnected { reason: String },
    /// One frame, one character per byte, control characters included.
    Frame { text: String, at_ms: u64 },
}

/// Cuts the stream at CR, LF and ETX.
#[derive(Default)]
struct Framer {
    buffer: Vec<u8>,
    /// The first piece after connecting may start mid-number ("0.25" out of
    /// "50.25"), so it is thrown away.
    synced: bool,
}

impl Framer {
    fn push(&mut self, bytes: &[u8], mut emit: impl FnMut(String)) {
        for &b in bytes {
            if matches!(b, b'\r' | b'\n' | 0x03) {
                let frame: String = self.buffer.drain(..).map(char::from).collect();
                if self.synced && !frame.trim().is_empty() {
                    emit(frame);
                }
                self.synced = true;
            } else if self.buffer.len() < 256 {
                self.buffer.push(b);
            } else {
                // Not a weighing frame at all; wait for the next line end.
                self.buffer.clear();
                self.synced = false;
            }
        }
    }
}

/// Reads the indicator until `stop` is set, reconnecting whenever the link drops.
pub fn watch_scale(conn: &Connection, poll: Option<&[u8]>, stop: &Arc<AtomicBool>, emit: impl Fn(ScaleEvent)) {
    let stopped = || stop.load(Ordering::Relaxed);
    while !stopped() {
        let reason = match open(conn, Duration::from_millis(250)) {
            Err(reason) => reason,
            Ok(mut link) => {
                emit(ScaleEvent::Connected);
                read_frames(link.as_mut(), poll, &stopped, &emit)
            }
        };
        if stopped() {
            return;
        }
        emit(ScaleEvent::Disconnected { reason });
        for _ in 0..20 {
            if stopped() {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
}

fn read_frames(link: &mut dyn Duplex, poll: Option<&[u8]>, stopped: &impl Fn() -> bool, emit: &impl Fn(ScaleEvent)) -> String {
    // An indicator that answers requests sends whole frames, so none is dropped.
    let mut framer = Framer { synced: poll.is_some(), ..Default::default() };
    let mut buf = [0u8; 512];
    let mut heard = Instant::now();
    let mut asked: Option<Instant> = None;
    while !stopped() {
        if let Some(command) = poll {
            if asked.is_none_or(|t| t.elapsed() > Duration::from_millis(250)) {
                if let Err(e) = link.write_all(command).and_then(|()| link.flush()) {
                    return plain(&e);
                }
                asked = Some(Instant::now());
            }
        }
        match link.read(&mut buf) {
            Ok(0) => return "the connection was closed".into(),
            Ok(n) => {
                heard = Instant::now();
                let at_ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
                framer.push(&buf[..n], |text| emit(ScaleEvent::Frame { text, at_ms }));
            }
            Err(e) if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock) => {
                // A dead Wi-Fi link gives no error, only silence.
                if heard.elapsed() > Duration::from_secs(8) {
                    return "nothing received for 8 seconds".into();
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return plain(&e),
        }
    }
    String::new()
}

pub fn serial_ports() -> Vec<String> {
    #[cfg(desktop)]
    {
        serialport::available_ports().unwrap_or_default().into_iter().map(|p| p.port_name).collect()
    }
    #[cfg(not(desktop))]
    Vec::new()
}

pub fn windows_printers() -> Vec<String> {
    #[cfg(windows)]
    {
        spooler::names().unwrap_or_default()
    }
    #[cfg(not(windows))]
    Vec::new()
}

#[cfg(windows)]
mod spooler {
    use windows::{
        core::{HSTRING, PCWSTR, PWSTR},
        Win32::Graphics::Printing::{
            ClosePrinter, EndDocPrinter, EndPagePrinter, EnumPrintersW, OpenPrinterW, StartDocPrinterW,
            StartPagePrinter, WritePrinter, DOC_INFO_1W, PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL,
            PRINTER_HANDLE, PRINTER_INFO_4W,
        },
    };

    struct Printer(PRINTER_HANDLE);
    impl Drop for Printer {
        fn drop(&mut self) {
            // SAFETY: the handle came from OpenPrinterW and is closed once.
            let _ = unsafe { ClosePrinter(self.0) };
        }
    }

    /// Sends bytes past the driver, so the printer sees its own command language.
    pub fn print_raw(name: &str, bytes: &[u8]) -> Result<(), String> {
        let failed = |what: &str| format!("{what} {name}: {}", windows::core::Error::from_win32().message());
        let wide = HSTRING::from(name);
        let mut handle = PRINTER_HANDLE::default();
        // SAFETY: every pointer refers to a local that outlives the call using it.
        unsafe {
            OpenPrinterW(&wide, &mut handle, None).map_err(|e| format!("Cannot open {name}: {}", e.message()))?;
            let printer = Printer(handle);
            let mut title: Vec<u16> = "Ration Depot label\0".encode_utf16().collect();
            let mut raw: Vec<u16> = "RAW\0".encode_utf16().collect();
            let doc = DOC_INFO_1W {
                pDocName: PWSTR(title.as_mut_ptr()),
                pOutputFile: PWSTR::null(),
                pDatatype: PWSTR(raw.as_mut_ptr()),
            };
            if StartDocPrinterW(printer.0, 1, &doc) == 0 {
                return Err(failed("Cannot start printing on"));
            }
            let _ = StartPagePrinter(printer.0);
            let mut written = 0u32;
            let sent = WritePrinter(printer.0, bytes.as_ptr().cast(), bytes.len() as u32, &mut written).as_bool()
                && written as usize == bytes.len();
            let error = (!sent).then(|| failed("Cannot print on"));
            let _ = EndPagePrinter(printer.0);
            let _ = EndDocPrinter(printer.0);
            error.map_or(Ok(()), Err)
        }
    }

    pub fn names() -> windows::core::Result<Vec<String>> {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let (mut needed, mut count) = (0u32, 0u32);
        // SAFETY: the first call only asks for the size; the second gets a buffer
        // of that size, aligned for the structs Windows writes at its start.
        unsafe {
            let _ = EnumPrintersW(flags, PCWSTR::null(), 4, None, &mut needed, &mut count);
            if needed == 0 {
                return Ok(vec![]);
            }
            let mut buffer = vec![0u64; (needed as usize).div_ceil(8)];
            let bytes = std::slice::from_raw_parts_mut(buffer.as_mut_ptr().cast::<u8>(), needed as usize);
            EnumPrintersW(flags, PCWSTR::null(), 4, Some(bytes), &mut needed, &mut count)?;
            let infos = std::slice::from_raw_parts(buffer.as_ptr().cast::<PRINTER_INFO_4W>(), count as usize);
            Ok(infos.iter().filter_map(|i| i.pPrinterName.to_string().ok()).collect())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::TcpListener, sync::mpsc};

    fn local(l: &TcpListener) -> Connection {
        Connection::Tcp { host: "127.0.0.1".into(), port: l.local_addr().unwrap().port() }
    }

    #[test]
    fn frames_are_cut_at_line_ends_and_the_first_piece_is_dropped() {
        let mut f = Framer::default();
        let mut got = vec![];
        for part in ["0.25kg\r\nST,GS,+  5", "0.25kg\r\n\r\n", "\x02+0050122", "1B\x03"] {
            f.push(part.as_bytes(), |s| got.push(s));
        }
        assert_eq!(got, ["ST,GS,+  50.25kg", "\x02+00501221B"]);
    }

    #[test]
    fn printer_gets_every_byte_and_its_answer_comes_back() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let conn = local(&l);
        let printer = thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut first = [0u8; 3];
            s.read_exact(&mut first).unwrap();
            s.write_all(&[0x04]).unwrap();
            let mut rest = Vec::new();
            s.read_to_end(&mut rest).unwrap();
            (first, rest.len())
        });
        let mut job = b"\x1b!?".to_vec();
        job.extend(vec![b'x'; 200_000]);
        assert_eq!(exchange(&conn, &job, 500).unwrap(), [0x04]);
        assert_eq!(printer.join().unwrap(), (*b"\x1b!?", 200_000));
    }

    #[test]
    fn a_missing_printer_is_reported_in_plain_words() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let conn = local(&l);
        drop(l);
        assert!(exchange(&conn, b"x", 0).unwrap_err().contains("connection refused"));
    }

    #[test]
    fn the_scale_link_reconnects() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let conn = local(&l);
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel();
        let watcher = thread::spawn({
            let stop = stop.clone();
            move || watch_scale(&conn, None, &stop, |e| drop(tx.send(e)))
        });
        for round in 0..2 {
            let (mut s, _) = l.accept().unwrap();
            s.write_all(format!("junk\r\nST,GS,+ {round}.00kg\r\n").as_bytes()).unwrap();
            drop(s);
        }
        let mut frames = vec![];
        while frames.len() < 2 {
            if let ScaleEvent::Frame { text, .. } = rx.recv_timeout(Duration::from_secs(6)).unwrap() {
                frames.push(text);
            }
        }
        stop.store(true, Ordering::Relaxed);
        watcher.join().unwrap();
        assert_eq!(frames, ["ST,GS,+ 0.00kg", "ST,GS,+ 1.00kg"]);
    }
}
