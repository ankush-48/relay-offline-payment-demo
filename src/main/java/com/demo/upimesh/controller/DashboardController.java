package com.demo.upimesh.controller;

import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
public class DashboardController {

    @GetMapping("/")
    public String home() {
        return new ClassPathResource("static/index.html").exists() ? "forward:/index.html" : "dashboard";
    }

    @GetMapping("/classic")
    public String classic() {
        return "dashboard";
    }
}
